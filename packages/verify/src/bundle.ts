/**
 * バンドル検査。ブラウザに配る JS にサーバーのモジュールや秘密が入っていないかを調べる。
 *
 * アプリを一時ディレクトリに写し、ブラウザ向けのソースマップを付けて本番ビルドする。
 * ソースマップの sources でどのモジュールが入ったかを知る。JS の本文とソースの中身で秘密を探す。
 * アプリのファイルは変えない。
 */
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export interface BundleRules {
  /** ブラウザに入ってはいけないモジュール。アプリのルートからの glob。 */
  readonly serverModules: readonly string[];
  /** ブラウザに入ってはいけない文字列。 */
  readonly secrets: readonly string[];
  /** ブラウザに入ってはいけない正規表現。 */
  readonly patterns: readonly string[];
  /** 値を秘密として扱う環境変数。NEXT_PUBLIC_ で始まるものは除く。 */
  readonly envFiles: readonly string[];
}

export const DEFAULT_RULES: BundleRules = {
  serverModules: [
    'src/db.ts',
    'src/auth.ts',
    'src/permissions.ts',
    'src/session.ts',
    'src/seed.ts',
    'src/**/*.operations.ts',
    '.reactive/**/*.authority.mts',
    '.reactive/authority.mts',
    'node_modules/@arkorlab/reactive-state/src/server/**',
    'node_modules/@arkorlab/reactive-state/src/authority/**',
    'node_modules/@arkorlab/reactive-state/src/sql/**',
    'vendor/reactive-state/src/server/**',
    'vendor/reactive-state/src/authority/**',
    'vendor/reactive-state/src/sql/**',
  ],
  secrets: [],
  patterns: [
    '-----BEGIN [A-Z ]*PRIVATE KEY-----',
    'AKIA[0-9A-Z]{16}',
    'sk_live_[0-9A-Za-z]{10,}',
    'REACTIVE_ENGINE_TOKEN',
    'REACTIVE_SESSION_SECRET',
  ],
  envFiles: ['.env', '.env.local', '.env.production', '.env.production.local'],
};

export interface Finding {
  readonly kind: 'server-module' | 'secret' | 'pattern' | 'env';
  readonly what: string;
  readonly where: string;
}

export interface BundleResult {
  readonly ok: boolean;
  readonly scanned: { readonly js: number; readonly maps: number; readonly sources: number };
  readonly findings: readonly Finding[];
  readonly buildDir: string;
}

/** `**` は区切りをまたぐ。`*` はまたがない。 */
export function globToRegExp(glob: string): RegExp {
  let out = '';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index] as string;
    if (char === '*' && glob[index + 1] === '*') {
      out += '.*';
      index += 1;
      if (glob[index + 1] === '/') index += 1;
    } else if (char === '*') out += '[^/]*';
    else if (char === '?') out += '[^/]';
    else out += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return new RegExp(`^${out}$`);
}

/** ソースマップの source をアプリのルートからの相対パスにする。 */
export function normalizeSource(source: string, appRoot: string): string {
  let value = source.replace(/^turbopack:\/\/\/?/, '').replace(/^webpack:\/\/\/?/, '').replace(/^file:\/\//, '');
  value = value.replace(/^\[project\]\//, '');
  if (value.startsWith(appRoot)) value = value.slice(appRoot.length + 1);
  value = value.replace(/^\.\//, '');
  const pnpm = /node_modules\/\.pnpm\/[^/]+\/node_modules\/(.*)$/.exec(value);
  if (pnpm !== null) value = `node_modules/${pnpm[1]}`;
  return value.split('?')[0] ?? value;
}

export function envSecrets(app: string, files: readonly string[]): Array<{ name: string; value: string }> {
  const out: Array<{ name: string; value: string }> = [];
  for (const file of files) {
    const full = path.join(app, file);
    if (!existsSync(full)) continue;
    for (const line of readFileSync(full, 'utf8').split('\n')) {
      const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (match === null) continue;
      const name = match[1] as string;
      const value = (match[2] as string).replace(/^['"]|['"]$/g, '');
      if (name.startsWith('NEXT_PUBLIC_') || value.length < 8) continue;
      out.push({ name, value });
    }
  }
  return out;
}

function walk(dir: string, predicate: (file: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) out.push(...walk(file, predicate));
    else if (predicate(file)) out.push(file);
  }
  return out;
}

interface SourceMap {
  readonly sources?: readonly string[];
  readonly sourcesContent?: ReadonlyArray<string | null>;
  readonly sections?: ReadonlyArray<{ readonly map: SourceMap }>;
}

function sourcesOf(map: SourceMap): Array<{ source: string; content: string | null }> {
  if (map.sections !== undefined) return map.sections.flatMap((section) => sourcesOf(section.map));
  return (map.sources ?? []).map((source, index) => ({ source, content: map.sourcesContent?.[index] ?? null }));
}

/** ビルド済みのブラウザ向けファイル（`.next/static`）を調べる。 */
export function scanStatic(staticDir: string, appRoot: string, rules: BundleRules, app: string): BundleResult {
  const findings: Finding[] = [];
  const serverModules = rules.serverModules.map((glob) => ({ glob, re: globToRegExp(glob) }));
  const patterns = rules.patterns.map((pattern) => new RegExp(pattern));
  const env = envSecrets(app, rules.envFiles);
  const jsFiles = walk(staticDir, (file) => file.endsWith('.js'));
  const mapFiles = walk(staticDir, (file) => file.endsWith('.js.map'));
  const seen = new Set<string>();
  let sources = 0;

  const scanText = (text: string, where: string): void => {
    for (const secret of rules.secrets) if (text.includes(secret)) findings.push({ kind: 'secret', what: secret, where });
    for (const pattern of patterns) {
      const match = pattern.exec(text);
      if (match !== null) findings.push({ kind: 'pattern', what: `${pattern.source} → ${match[0].slice(0, 40)}`, where });
    }
    for (const { name, value } of env) if (text.includes(value)) findings.push({ kind: 'env', what: name, where });
  };

  for (const file of jsFiles) scanText(readFileSync(file, 'utf8'), path.relative(staticDir, file));
  for (const file of mapFiles) {
    let map: SourceMap;
    try {
      map = JSON.parse(readFileSync(file, 'utf8')) as SourceMap;
    } catch {
      continue;
    }
    for (const { source } of sourcesOf(map)) {
      sources += 1;
      const normalized = normalizeSource(source, appRoot);
      const hit = serverModules.find(({ re }) => re.test(normalized));
      const key = `${normalized}`;
      if (hit !== undefined && !seen.has(key)) {
        seen.add(key);
        findings.push({ kind: 'server-module', what: normalized, where: path.relative(staticDir, file) });
      }
    }
  }
  return { ok: findings.length === 0, scanned: { js: jsFiles.length, maps: mapFiles.length, sources }, findings, buildDir: staticDir };
}

const CONFIGS = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js'];

/** アプリを写してブラウザ向けソースマップ付きで本番ビルドする。写した場所を返す。 */
export function buildWithSourceMaps(app: string, log: (line: string) => void): string {
  return buildCopy(app, log, { sourceMaps: true });
}

const buildRoots = new Set<string>();

/** 本番ビルド用の一時ディレクトリを作り、removeBuildCopies で消す対象に加える。 */
export function newBuildRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'atemplate-bundle-'));
  buildRoots.add(root);
  return root;
}

/**
 * 本番ビルドの写しを消す。写しは node_modules を含み 1 つで 1GB を超えるので、検証の終わりに必ず消す。
 * 消さずに調べたいときは ATEMPLATE_KEEP_BUILDS=1 を付ける。
 */
export function removeBuildCopies(env: NodeJS.ProcessEnv = process.env): void {
  if (env['ATEMPLATE_KEEP_BUILDS'] === '1') return;
  for (const root of buildRoots) rmSync(root, { recursive: true, force: true });
  buildRoots.clear();
}

/** アプリを一時ディレクトリに写して本番ビルドする。アプリのファイルは変えない。写しは removeBuildCopies で消す。 */
export function buildCopy(app: string, log: (line: string) => void, options: { readonly sourceMaps: boolean }): string {
  const root = newBuildRoot();
  const copy = path.join(root, path.basename(app));
  // Turbopack は root の外へのリンクを追わないので node_modules も写す。リンクは書いたまま写す。
  cpSync(app, copy, {
    recursive: true,
    verbatimSymlinks: true,
    mode: constants.COPYFILE_FICLONE,
    filter: (source) => {
      const relative = path.relative(app, source);
      const top = relative.split(path.sep)[0];
      return !['.next', '.data', '.git', '.arkor', '.upwind'].includes(top ?? '') && !relative.startsWith(`.atemplate${path.sep}`);
    },
  });
  if (options.sourceMaps) {
    const existing = CONFIGS.find((name) => existsSync(path.join(copy, name)));
    if (existing !== undefined) {
      const ext = path.extname(existing);
      renameSync(path.join(copy, existing), path.join(copy, `next.config.original${ext}`));
      writeFileSync(
        path.join(copy, `next.config${ext}`),
        '// @ts-nocheck atemplate verify bundle が一時コピーにだけ書く。\n' +
          `import original from './next.config.original${ext === '.ts' || ext === '.mts' ? '' : ext}';\n` +
          'export default typeof original === "function"\n' +
          '  ? async (...args) => ({ ...(await original(...args)), productionBrowserSourceMaps: true })\n' +
          '  : { ...original, productionBrowserSourceMaps: true };\n',
      );
    } else {
      writeFileSync(path.join(copy, 'next.config.mjs'), 'export default { productionBrowserSourceMaps: true };\n');
    }
  }
  const adapter = path.join(app, 'node_modules', '@arkorlab', 'reactive-state', 'src', 'next', 'adapter.ts');
  log(`本番ビルド${options.sourceMaps ? '（ソースマップ付き）' : ''}（${copy}）`);
  try {
    execFileSync(path.join(copy, 'node_modules', '.bin', 'next'), ['build'], {
      cwd: copy,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: {
        ...process.env,
        NEXT_TELEMETRY_DISABLED: '1',
        ...(existsSync(adapter) ? { NEXT_ADAPTER_PATH: adapter } : {}),
      },
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string };
    throw new Error(`本番ビルドが失敗した（${copy}）\n${failure.stdout ?? ''}\n${failure.stderr ?? ''}`.trim());
  }
  return copy;
}

export function loadRules(raw: Readonly<Record<string, unknown>>): BundleRules {
  const bundle = (raw.bundle ?? {}) as Partial<Record<keyof BundleRules, unknown>>;
  const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []);
  return {
    serverModules: [...DEFAULT_RULES.serverModules, ...list(bundle.serverModules)],
    secrets: [...DEFAULT_RULES.secrets, ...list(bundle.secrets)],
    patterns: [...DEFAULT_RULES.patterns, ...list(bundle.patterns)],
    envFiles: [...DEFAULT_RULES.envFiles, ...list(bundle.envFiles)],
  };
}

export function formatBundle(result: BundleResult): string {
  const lines = [
    `${result.ok ? 'ok  ' : 'FAIL'} bundle: JS ${result.scanned.js} 個、ソースマップ ${result.scanned.maps} 個、ソース ${result.scanned.sources} 件を調べた`,
  ];
  for (const finding of result.findings) lines.push(`    FAIL ${finding.kind} ${finding.what}（${finding.where}）`);
  lines.push(`  ビルド: ${result.buildDir}`);
  return lines.join('\n');
}
