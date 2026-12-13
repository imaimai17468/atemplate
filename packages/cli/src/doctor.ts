import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

import { HOOKS_PATH } from './gate.ts';
import { writeRules } from './rules.ts';
import { atLeast, parseVersion, sameMinor } from './semver.ts';
import { SUPPORT } from '@atemplate/verify';

export type Status = 'ok' | 'warn' | 'fail' | 'skip';

export interface Check {
  readonly id: string;
  readonly status: Status;
  readonly message: string;
  readonly fix?: string;
}

export interface DocsRef {
  readonly ref: string;
  readonly base: string;
  readonly note?: string;
}

export interface DoctorReport {
  readonly app: string;
  readonly checks: readonly Check[];
  readonly installed: Readonly<Record<string, string | null>>;
  readonly docs: { readonly reactiveState: DocsRef | null; readonly upwind: DocsRef | null };
  readonly pstack: { readonly path: string; readonly version: string | null } | null;
}

export interface DoctorOptions {
  readonly app: string;
  readonly nodeVersion?: string;
  readonly home?: string;
}

interface StackFile {
  readonly atemplate?: { readonly ref?: string };
  readonly reactiveState?: { readonly ref?: string; readonly contentHash?: string };
  readonly pstack?: { readonly ref?: string; readonly version?: string };
}

interface Manifest {
  readonly atemplateRef: string;
  readonly files: Readonly<Record<string, string>>;
}

/** git リポジトリなら、pre-push フック（atemplate/hooks）が有効かを確認する。 */
export function checkHooks(app: string): Check[] {
  if (!existsSync(path.join(app, '.git')) || !existsSync(path.join(app, HOOKS_PATH, 'pre-push'))) return [];
  const result = spawnSync('git', ['config', 'core.hooksPath'], { cwd: app, encoding: 'utf8' });
  const value = (result.stdout ?? '').trim();
  if (value === HOOKS_PATH) return [{ id: 'hooks', status: 'ok', message: `pre-push フックが有効（core.hooksPath=${HOOKS_PATH}）` }];
  return [
    {
      id: 'hooks',
      status: 'warn',
      message: `pre-push フックが無効（core.hooksPath=${value === '' ? '未設定' : value}）`,
      fix: `git config core.hooksPath ${HOOKS_PATH} を実行する。push の前に atemplate ready の記録を照合するようになる。`,
    },
  ];
}

/** create-atemplate で作ったアプリの管理ファイルと vendor を確かめる。 */
export function checkManaged(app: string): Check[] {
  const manifest = readJson<Manifest>(path.join(app, 'atemplate', 'manifest.json'));
  if (manifest === null) return [];
  const checks: Check[] = [];
  const changed: string[] = [];
  const missing: string[] = [];
  for (const [file, hash] of Object.entries(manifest.files)) {
    const full = path.join(app, file);
    if (!existsSync(full)) missing.push(file);
    else if (createHash('sha256').update(readFileSync(full)).digest('hex') !== hash) changed.push(file);
  }
  if (missing.length > 0) {
    checks.push({ id: 'managed', status: 'fail', message: `管理ファイルが無い: ${missing.join(', ')}`, fix: 'atemplate upgrade で再生成するか、削除した理由をオペレーターに伝える。' });
  } else if (changed.length > 0) {
    checks.push({
      id: 'managed',
      status: 'warn',
      message: `管理ファイルが直されている: ${changed.join(', ')}`,
      fix: 'atemplate upgrade は 3-way マージで変更箇所を残す。変更の理由が atemplate 側の不具合なら atemplate に報告する。',
    });
  } else {
    checks.push({ id: 'managed', status: 'ok', message: `管理ファイル ${Object.keys(manifest.files).length} 個は atemplate ${manifest.atemplateRef.slice(0, 12)} のまま` });
  }
  const stack = readJson<StackFile>(path.join(app, 'atemplate', 'stack.json'));
  const placed = readJson<{ ref?: string }>(path.join(app, 'atemplate', 'vendor', 'reactive-state', '.atemplate-source.json'));
  if (stack?.reactiveState?.ref !== undefined && placed?.ref !== stack.reactiveState.ref) {
    checks.push({
      id: 'vendor',
      status: 'fail',
      message: `atemplate/vendor/reactive-state が stack.json の ${stack.reactiveState.ref.slice(0, 12)} でない（${placed?.ref?.slice(0, 12) ?? '無し'}）`,
      fix: 'pnpm install を実行する。preinstall が atemplate/vendor/ を再作成する。',
    });
  }
  return checks;
}

interface AtemplateConfig {
  readonly reactiveStateRef?: string;
}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  } catch {
    return null;
  }
}

/** アプリから上へたどって入っているパッケージの版を読む。pnpm のリンクも追う。 */
export function installedVersion(app: string, name: string): string | null {
  let dir = path.resolve(app);
  for (;;) {
    const manifest = readJson<{ version?: string }>(path.join(dir, 'node_modules', name, 'package.json'));
    if (manifest?.version !== undefined) return manifest.version;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function rawBase(repository: string, ref: string, docsPath: string): string {
  return `https://raw.githubusercontent.com/${repository}/${ref}/${docsPath}/`;
}

function reactiveStateDocs(app: string, installed: string | null): { docs: DocsRef | null; check: Check } {
  const { repository, docsPath } = SUPPORT.reactiveState;
  if (installed === null) {
    return {
      docs: null,
      check: {
        id: 'reactive-state',
        status: 'skip',
        message: '@arkorlab/reactive-state は入っていない',
      },
    };
  }
  const config = readJson<AtemplateConfig>(path.join(app, '.atemplate', 'config.json'));
  const stack = readJson<StackFile>(path.join(app, 'atemplate', 'stack.json'));
  const ref = stack?.reactiveState?.ref ?? config?.reactiveStateRef;
  if (ref !== undefined && /^[0-9a-f]{7,40}$/.test(ref)) {
    return {
      docs: { ref, base: rawBase(repository, ref, docsPath) },
      check: { id: 'reactive-state', status: 'ok', message: `${installed}（コミット ${ref.slice(0, 12)}）` },
    };
  }
  return {
    docs: {
      ref: 'main',
      base: rawBase(repository, 'main', docsPath),
      note: 'インストール済みのコミットが不明なため main を参照する。main はインストール済みのバージョンより新しい場合がある。',
    },
    check: {
      id: 'reactive-state',
      status: 'warn',
      message: `${installed}。入っているコミットがわからない`,
      fix: '.atemplate/config.json に {"reactiveStateRef": "<インストールしたコミットの sha>"} を書く。npm で公開されるまで reactive-state にはバージョンのタグが無い。',
    },
  };
}

/**
 * Upwind のドキュメントは v0.5.0 のタグから web-site にある。それより前は main を読み、Next release の印を見る。
 * v0.5.0 のタグの文書はリリースの前に書かれたため、0.5.0 に入ったものに Next release の印が付いている。
 */
function upwindDocs(version: string): DocsRef {
  const { repository, docsPath } = SUPPORT.upwind;
  if (version === '0.5.0') {
    return {
      ref: `v${version}`,
      base: rawBase(repository, `v${version}`, docsPath),
      note: 'v0.5.0 のタグの文書は 0.4.0 を現行として書かれている。Next release の印が付いた節と項目も 0.5.0 に入っている（resources/release-status.md）。',
    };
  }
  if (atLeast(version, '0.5.0')) {
    return { ref: `v${version}`, base: rawBase(repository, `v${version}`, docsPath) };
  }
  return {
    ref: 'main',
    base: rawBase(repository, 'main', docsPath),
    note: `入っている ${version} のタグにはドキュメントが無い。main を読み、Next release の印が付いた節と項目は使わない（resources/release-status.md）。`,
  };
}

function checkUpwind(app: string, installed: Record<string, string | null>, next: string | null): { checks: Check[]; docs: DocsRef | null } {
  const versions = SUPPORT.upwind.packages
    .map((name): readonly [string, string | null] => [name, installedVersion(app, name)])
    .filter((entry): entry is readonly [string, string] => entry[1] !== null);
  for (const [name, version] of versions) installed[name] = version;
  if (versions.length === 0) {
    return { checks: [{ id: 'upwind', status: 'skip', message: 'Upwind は入っていない' }], docs: null };
  }
  const checks: Check[] = [];
  const distinct = new Set(versions.map(([, version]) => version));
  if (distinct.size > 1) {
    checks.push({
      id: 'upwind',
      status: 'fail',
      message: `Upwind のパッケージのバージョンが揃っていない: ${versions.map(([n, v]) => `${n}@${v}`).join(', ')}`,
      fix: 'upwind と @stayingupwind/* を同じバージョンに揃える。',
    });
  } else {
    checks.push({ id: 'upwind', status: 'ok', message: `${[...distinct][0]}` });
  }
  const adapter = installedVersion(app, '@stayingupwind/adapter');
  const rule = SUPPORT.upwind.nextBelowForOldAdapter;
  if (adapter !== null && next !== null && !atLeast(adapter, rule.adapterBelow) && atLeast(next, rule.nextBelow)) {
    checks.push({
      id: 'upwind-next',
      status: 'fail',
      message: `@stayingupwind/adapter ${adapter} は Next.js ${next} をビルドできない`,
      fix: `upwind と @stayingupwind/* を 0.5.0 以上に上げるか、next を 16.4.5 に固定する。出典: ${SUPPORT.upwind.source}`,
    });
  }
  const primary = versions[0]?.[1] ?? '0.0.0';
  return { checks, docs: upwindDocs(primary) };
}

const NEXT_CONFIGS = ['next.config.ts', 'next.config.mts', 'next.config.js', 'next.config.mjs'];

function checkProject(app: string): Check[] {
  const checks: Check[] = [];
  const hasApp = existsSync(path.join(app, 'src', 'app')) || existsSync(path.join(app, 'app'));
  const hasPages = existsSync(path.join(app, 'src', 'pages')) || existsSync(path.join(app, 'pages'));
  if (!hasApp) {
    checks.push({ id: 'app-router', status: 'fail', message: 'app ディレクトリが無い', fix: 'reactive-state は App Router だけで動く。' });
  } else if (hasPages) {
    checks.push({ id: 'app-router', status: 'fail', message: 'pages ディレクトリがある', fix: 'reactive-state は Pages Router に対応していない。App Router に移行するか、reactive-state の採用を見送る。' });
  } else {
    checks.push({ id: 'app-router', status: 'ok', message: 'App Router' });
  }
  for (const name of NEXT_CONFIGS) {
    const file = path.join(app, name);
    if (!existsSync(file)) continue;
    const text = readFileSync(file, 'utf8');
    if (/pageExtensions\s*:/.test(text)) {
      checks.push({ id: 'page-extensions', status: 'fail', message: `${name} が pageExtensions を変えている`, fix: 'reactive-state は Next.js の既定の pageExtensions だけを受け付ける。' });
    }
    if (/cacheComponents\s*:\s*false/.test(text)) {
      checks.push({ id: 'cache-components', status: 'fail', message: `${name} が cacheComponents を false にしている`, fix: 'reactive-state には Cache Components が必要。' });
    }
  }
  const manifest = readJson<{ scripts?: Record<string, string> }>(path.join(app, 'package.json'));
  const webpack = Object.entries(manifest?.scripts ?? {}).filter(([, command]) => /--webpack\b/.test(command));
  if (webpack.length > 0) {
    checks.push({ id: 'turbopack', status: 'fail', message: `webpack で実行するスクリプトがある: ${webpack.map(([n]) => n).join(', ')}`, fix: 'reactive-state は Turbopack でのみ動作する。' });
  }
  return checks;
}

const HOME_PSTACK_ROOTS = (home: string): string[] => [
  path.join(home, '.claude', 'plugins'),
  path.join(home, '.cursor', 'plugins'),
  path.join(home, '.claude', 'skills'),
  path.join(home, '.agents', 'skills'),
  path.join(home, '.codex', 'skills'),
  path.join(home, '.pi', 'agent', 'skills'),
];

const PSTACK_ROOTS = (home: string, app: string): string[] => [
  ...HOME_PSTACK_ROOTS(home),
  path.join(app, '.claude', 'skills'),
  path.join(app, '.agents', 'skills'),
  path.join(app, '.cursor', 'skills'),
];

/** poteto-mode/SKILL.md を探す。浅い順に見て最初のものを返す。 */
export function findPstack(home: string, app: string, roots = PSTACK_ROOTS(home, app)): { path: string; version: string | null } | null {
  const maxDepth = 7;
  for (const root of roots) {
    const queue: Array<[string, number]> = [[root, 0]];
    while (queue.length > 0) {
      const [dir, depth] = queue.shift() as [string, number];
      let entries: string[];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      if (path.basename(dir) === 'poteto-mode' && entries.includes('SKILL.md')) {
        return { path: path.join(dir, 'SKILL.md'), version: pstackVersion(dir) };
      }
      if (depth >= maxDepth) continue;
      for (const entry of entries) {
        if (entry === 'node_modules' || entry.startsWith('.git')) continue;
        const child = path.join(dir, entry);
        try {
          if (statSync(child).isDirectory()) queue.push([child, depth + 1]);
        } catch {
          // 壊れたリンクは飛ばす。
        }
      }
    }
  }
  return null;
}

function pstackVersion(skillDir: string): string | null {
  let dir = skillDir;
  for (let i = 0; i < 4; i += 1) {
    for (const manifest of ['plugin.json', '.cursor-plugin/plugin.json', '.claude-plugin/plugin.json']) {
      const json = readJson<{ name?: string; version?: string }>(path.join(dir, manifest));
      if (json?.name === 'pstack' && json.version !== undefined) return json.version;
    }
    dir = path.dirname(dir);
  }
  return null;
}

/** pstack のスキルを置く場所。atemplate/bin/sync.mjs の SKILL_DIRS と同じ。 */
const APP_SKILL_DIRS = ['.claude/skills', '.agents/skills'] as const;

/** stack.json に pstack があれば、sync.mjs がアプリに置いたものを見る。無ければ null。 */
function checkVendoredPstack(app: string, home: string): { check: Check; pstack: DoctorReport['pstack'] } | null {
  const spec = readJson<StackFile>(path.join(app, 'atemplate', 'stack.json'))?.pstack;
  if (spec?.ref === undefined) return null;
  const ref = spec.ref;
  const version = spec.version ?? null;
  const stale = APP_SKILL_DIRS.filter(
    (dir) => readJson<{ source?: string; ref?: string }>(path.join(app, dir, 'poteto-mode', '.atemplate-source.json'))?.ref !== ref,
  );
  const pstack = { path: path.join(app, APP_SKILL_DIRS[0], 'poteto-mode', 'SKILL.md'), version };
  if (stale.length > 0) {
    return {
      pstack,
      check: {
        id: 'pstack',
        status: 'fail',
        message: `${stale.join(', ')} の pstack が stack.json の ${ref.slice(0, 12)} でない`,
        fix: 'pnpm install を実行する。preinstall が pstack のスキルを再配置する。',
      },
    };
  }
  const outside = findPstack(home, app, HOME_PSTACK_ROOTS(home));
  if (outside !== null && outside.version !== version) {
    return {
      pstack,
      check: {
        id: 'pstack',
        status: 'warn',
        message: `アプリの pstack は ${version ?? 'バージョン不明'}。ほかに ${outside.version ?? 'バージョン不明'} がある（${outside.path}）`,
        fix: '同じ名前のスキルが 2 つ読み込まれる。アプリ外の pstack をアンインストールするか、同じバージョンにする。',
      },
    };
  }
  return { pstack, check: { id: 'pstack', status: 'ok', message: `${version ?? 'バージョン不明'}（アプリに配置したもの、${ref.slice(0, 12)}）` } };
}

export function doctor(options: DoctorOptions): DoctorReport {
  const app = path.resolve(options.app);
  const home = options.home ?? homedir();
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const checks: Check[] = [];
  const installed: Record<string, string | null> = {};

  checks.push(
    atLeast(nodeVersion, SUPPORT.node.minimum)
      ? { id: 'node', status: 'ok', message: nodeVersion }
      : { id: 'node', status: 'fail', message: `Node.js ${nodeVersion}`, fix: `Node.js ${SUPPORT.node.minimum} 以上にする。` },
  );

  if (readJson(path.join(app, 'package.json')) === null) {
    checks.push({ id: 'package', status: 'fail', message: `${app} に package.json が無い`, fix: 'アプリのルートで実行するか --app でパスを指定する。' });
    return { app, checks, installed, docs: { reactiveState: null, upwind: null }, pstack: findPstack(home, app) };
  }

  const next = installedVersion(app, 'next');
  installed.next = next;
  if (next === null) {
    checks.push({ id: 'next', status: 'fail', message: 'next がインストールされていない', fix: '依存をインストールしてから実行する。' });
  } else if (parseVersion(next)?.major !== SUPPORT.next.major) {
    checks.push({ id: 'next', status: 'fail', message: `Next.js ${next}`, fix: `reactive-state には Next.js ${SUPPORT.next.major} が必要。出典: ${SUPPORT.next.source}` });
  } else if (next !== SUPPORT.next.tested) {
    checks.push({ id: 'next', status: 'warn', message: `Next.js ${next}。検証済みのバージョンは ${SUPPORT.next.tested}` });
  } else {
    checks.push({ id: 'next', status: 'ok', message: next });
  }

  const react = installedVersion(app, 'react');
  installed.react = react;
  if (react === null || !sameMinor(react, SUPPORT.react.minor)) {
    checks.push({ id: 'react', status: 'fail', message: `React ${react ?? '無し'}`, fix: `React 19.3 にする。出典: ${SUPPORT.react.source}` });
  } else {
    checks.push({ id: 'react', status: 'ok', message: react });
  }

  const reactive = installedVersion(app, SUPPORT.reactiveState.packageName);
  installed[SUPPORT.reactiveState.packageName] = reactive;
  const reactiveDocs = reactiveStateDocs(app, reactive);
  checks.push(reactiveDocs.check);

  const upwind = checkUpwind(app, installed, next);
  checks.push(...upwind.checks);

  checks.push(...checkProject(app));
  checks.push(...checkManaged(app));
  checks.push(...checkHooks(app));
  const docsBase = reactiveDocs.docs?.base;
  if (docsBase !== undefined && existsSync(path.join(app, 'atemplate', 'rules'))) {
    const stale = writeRules(app, docsBase, true);
    checks.push(
      stale.length === 0
        ? { id: 'rules', status: 'ok', message: 'ルールの出力は最新' }
        : { id: 'rules', status: 'warn', message: `ルールの出力が古い: ${stale.join(', ')}`, fix: 'pnpm atemplate rules を実行する。' },
    );
  }

  const vendored = checkVendoredPstack(app, home);
  if (vendored !== null) {
    checks.push(vendored.check);
    return { app, checks, installed, docs: { reactiveState: reactiveDocs.docs, upwind: upwind.docs }, pstack: vendored.pstack };
  }
  const pstack = findPstack(home, app);
  if (pstack === null) {
    checks.push({
      id: 'pstack',
      status: 'fail',
      message: 'pstack が見つからない',
      fix: `インストールする。Claude Code: ${SUPPORT.pstack.install.claudeCode} / Cursor: ${SUPPORT.pstack.install.cursor} / ほか: ${SUPPORT.pstack.install.other}`,
    });
  } else if (pstack.version !== null && pstack.version !== SUPPORT.pstack.tested) {
    checks.push({ id: 'pstack', status: 'warn', message: `pstack ${pstack.version}。検証済みのバージョンは ${SUPPORT.pstack.tested}（${pstack.path}）` });
  } else {
    checks.push({ id: 'pstack', status: 'ok', message: `${pstack.version ?? 'バージョン不明'}（${pstack.path}）` });
  }

  return { app, checks, installed, docs: { reactiveState: reactiveDocs.docs, upwind: upwind.docs }, pstack };
}

const MARK: Record<Status, string> = { ok: 'ok  ', warn: 'warn', fail: 'FAIL', skip: 'skip' };

export function formatReport(report: DoctorReport): string {
  const lines = [`atemplate doctor: ${report.app}`];
  for (const check of report.checks) {
    lines.push(`  ${MARK[check.status]} ${check.id}: ${check.message}`);
    if (check.fix !== undefined && check.status !== 'ok') lines.push(`       対処: ${check.fix}`);
  }
  const { reactiveState, upwind } = report.docs;
  lines.push('読むドキュメント:');
  if (reactiveState !== null) {
    lines.push(`  reactive-state: ${reactiveState.base}README.md`);
    if (reactiveState.note !== undefined) lines.push(`    ${reactiveState.note}`);
  }
  if (upwind !== null) {
    lines.push(`  Upwind: ${upwind.base}index.md`);
    if (upwind.note !== undefined) lines.push(`    ${upwind.note}`);
  }
  const failed = report.checks.filter((check) => check.status === 'fail').length;
  lines.push(failed === 0 ? '結果: 続行可' : `結果: 失敗（${failed} 件）`);
  return lines.join('\n');
}

export function failed(report: DoctorReport): boolean {
  return report.checks.some((check) => check.status === 'fail');
}
