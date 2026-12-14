/**
 * atemplate upgrade: 対応表に沿って版を上げ、管理ファイルを 3-way マージで更新する。
 * 書き出したもの（src/ など）はアプリのもの。管理ファイルだけを追従させる（shadcn や create-t3-app と同じ考え方）。
 *
 * - base: アプリを作った（前に上げた）ときの atemplate の雛形。atemplate/manifest.json の atemplateRef で取る。
 * - theirs: 上げる先の atemplate の雛形。
 * - ours: アプリの今のファイル。
 * ours が base のままなら theirs にする。直されていれば git merge-file で混ぜ、ぶつかったら印を残して知らせる。
 * package.json は雛形が持つ依存とスクリプトだけを、キーごとに同じ考え方で更新する。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const REPO = 'imaimai17468/atemplate';

export interface TemplateSource {
  readonly ref: string;
  readonly dir: string;
  /** 雛形を取り出した一時ディレクトリ。upgrade の終わりに消す。 */
  readonly work?: string;
}

export type FileResult = 'unchanged' | 'updated' | 'merged' | 'conflict' | 'added' | 'kept';

export interface UpgradeReport {
  readonly from: string;
  readonly to: string;
  readonly files: ReadonlyArray<{ readonly file: string; readonly result: FileResult }>;
  readonly packages: ReadonlyArray<{ readonly key: string; readonly from: string | null; readonly to: string | null; readonly result: 'updated' | 'kept' | 'added' }>;
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

async function download(ref: string): Promise<TemplateSource> {
  const response = await fetch(`https://codeload.github.com/${REPO}/tar.gz/${ref}`);
  if (response.status === 404) {
    // create-atemplate --local で生成したアプリは、GitHub に push していないコミットを基準に持ちうる。
    throw new Error(`${REPO}@${ref} が GitHub に無い: HTTP 404。--local で生成したアプリなら、このコミットを持つ atemplate のリポジトリを --local <dir> で指定する。`);
  }
  if (!response.ok) throw new Error(`${REPO}@${ref} を取れなかった: HTTP ${response.status}`);
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-upgrade-'));
  try {
    const file = path.join(work, 'atemplate.tar.gz');
    writeFileSync(file, Buffer.from(await response.arrayBuffer()));
    execFileSync('tar', ['-xzf', file, '-C', work]);
    const top = readdirSync(work).find((name) => name !== 'atemplate.tar.gz');
    if (top === undefined) throw new Error(`${REPO}@${ref} が空だった`);
    return { ref, dir: path.join(work, top, 'template'), work };
  } catch (error) {
    rmSync(work, { recursive: true, force: true });
    throw error;
  }
}

export async function resolveRef(ref: string): Promise<string> {
  if (/^[0-9a-f]{40}$/.test(ref)) return ref;
  const response = await fetch(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`, {
    headers: { Accept: 'application/vnd.github.sha', 'User-Agent': 'atemplate-upgrade' },
  });
  if (!response.ok) throw new Error(`${REPO} の ${ref} を解決できなかった: HTTP ${response.status}`);
  return (await response.text()).trim();
}

/** atemplate のリポジトリ（ローカルか GitHub）から雛形の場所を返す。 */
export async function templateAt(ref: string, local?: string): Promise<TemplateSource> {
  if (local !== undefined) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: local, encoding: 'utf8' }).trim();
    if (ref === head || ref === 'local') return { ref: head, dir: path.join(local, 'template') };
    const archive = spawnSync('git', ['archive', '--format=tar', ref, 'template'], { cwd: local, maxBuffer: 256 * 1024 * 1024 });
    if (archive.status !== 0) throw new Error(`${local} に ${ref} が無い`);
    const work = mkdtempSync(path.join(tmpdir(), 'atemplate-upgrade-base-'));
    try {
      writeFileSync(path.join(work, 't.tar'), archive.stdout);
      execFileSync('tar', ['-xf', path.join(work, 't.tar'), '-C', work]);
    } catch (error) {
      rmSync(work, { recursive: true, force: true });
      throw error;
    }
    return { ref, dir: path.join(work, 'template'), work };
  }
  return download(await resolveRef(ref));
}

/** 雛形のファイルを、create-atemplate がアプリに書いたときの形にする。 */
export function asWritten(file: string, text: string, ref: string): string {
  if (file === 'atemplate/stack.json') {
    const stack = JSON.parse(text) as { atemplate: { ref: string } };
    stack.atemplate.ref = ref;
    return `${JSON.stringify(stack, null, 2)}\n`;
  }
  return text;
}

function readTemplate(source: TemplateSource, file: string): string | null {
  const name = file === '.gitignore' ? 'gitignore' : file;
  const full = path.join(source.dir, name);
  return existsSync(full) ? asWritten(file, readFileSync(full, 'utf8'), source.ref) : null;
}

function merge(ours: string, base: string, theirs: string): { text: string; conflict: boolean } {
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-merge-'));
  try {
    const files = ['ours', 'base', 'theirs'].map((name) => path.join(work, name));
    writeFileSync(files[0] as string, ours);
    writeFileSync(files[1] as string, base);
    writeFileSync(files[2] as string, theirs);
    const result = spawnSync('git', ['merge-file', '-p', '-L', 'アプリ', '-L', '前のテンプレート', '-L', '新しいテンプレート', ...files], { encoding: 'utf8' });
    if (result.status === null || result.status < 0) throw new Error(`git merge-file が動かなかった: ${result.stderr}`);
    return { text: result.stdout, conflict: result.status > 0 };
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export function upgradeFile(app: string, file: string, base: string | null, theirs: string): FileResult {
  const full = path.join(app, file);
  if (!existsSync(full)) {
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, theirs);
    return 'added';
  }
  const ours = readFileSync(full, 'utf8');
  if (ours === theirs) return 'unchanged';
  if (base === null || ours === base) {
    writeFileSync(full, theirs);
    return 'updated';
  }
  const merged = merge(ours, base, theirs);
  writeFileSync(full, merged.text);
  return merged.conflict ? 'conflict' : 'merged';
}

type Manifest = Record<string, unknown> & { scripts?: Record<string, string>; dependencies?: Record<string, string>; devDependencies?: Record<string, string> };

/** package.json の雛形が持つキーだけを 3-way で更新する。 */
export function upgradePackageJson(app: string, base: Manifest, theirs: Manifest): UpgradeReport['packages'] {
  const file = path.join(app, 'package.json');
  const ours = JSON.parse(readFileSync(file, 'utf8')) as Manifest;
  const changes: Array<UpgradeReport['packages'][number]> = [];
  for (const section of ['scripts', 'dependencies', 'devDependencies', 'pnpm'] as const) {
    const theirSection = (theirs[section] ?? {}) as Record<string, unknown>;
    const baseSection = (base[section] ?? {}) as Record<string, unknown>;
    const ourSection = ((ours[section] ??= {}) as Record<string, unknown>);
    for (const [key, value] of Object.entries(theirSection)) {
      const current = ourSection[key];
      if (JSON.stringify(current) === JSON.stringify(value)) continue;
      const label = `${section}.${key}`;
      if (current === undefined) {
        ourSection[key] = value;
        changes.push({ key: label, from: null, to: JSON.stringify(value), result: 'added' });
      } else if (JSON.stringify(current) === JSON.stringify(baseSection[key])) {
        ourSection[key] = value;
        changes.push({ key: label, from: JSON.stringify(current), to: JSON.stringify(value), result: 'updated' });
      } else {
        changes.push({ key: label, from: JSON.stringify(current), to: JSON.stringify(value), result: 'kept' });
      }
    }
  }
  writeFileSync(file, `${JSON.stringify(ours, null, 2)}\n`);
  return changes;
}

export interface UpgradeOptions {
  readonly app: string;
  readonly to: string;
  readonly local?: string;
}

export async function upgrade(options: UpgradeOptions): Promise<UpgradeReport> {
  const app = path.resolve(options.app);
  const manifestFile = path.join(app, 'atemplate', 'manifest.json');
  if (!existsSync(manifestFile)) throw new Error(`${manifestFile} が無い。create-atemplate で生成したアプリで実行する。`);
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { atemplateRef: string; files: Record<string, string> };
  const base = await templateAt(manifest.atemplateRef, options.local);
  try {
    const theirs = await templateAt(options.to, options.local);
    try {
      return upgradeFrom(app, manifestFile, base, theirs);
    } finally {
      if (theirs.work !== undefined) rmSync(theirs.work, { recursive: true, force: true });
    }
  } finally {
    if (base.work !== undefined) rmSync(base.work, { recursive: true, force: true });
  }
}

function upgradeFrom(app: string, manifestFile: string, base: TemplateSource, theirs: TemplateSource): UpgradeReport {
  const managed = (JSON.parse(readFileSync(path.join(theirs.dir, 'atemplate', 'managed.json'), 'utf8')) as { files: string[] }).files;

  const files: Array<UpgradeReport['files'][number]> = [];
  const hashes: Record<string, string> = {};
  for (const file of managed) {
    const next = readTemplate(theirs, file);
    if (next === null) continue;
    const result = upgradeFile(app, file, readTemplate(base, file), next);
    files.push({ file, result });
    // 記録するのは新しい雛形のハッシュ。直した所が残ったファイルは doctor が「直されている」と出す。
    hashes[file] = sha256(next);
  }
  const packages = upgradePackageJson(
    app,
    JSON.parse(readFileSync(path.join(base.dir, 'package.json'), 'utf8')) as Manifest,
    JSON.parse(readFileSync(path.join(theirs.dir, 'package.json'), 'utf8')) as Manifest,
  );
  writeFileSync(manifestFile, `${JSON.stringify({ atemplateRef: theirs.ref, files: hashes }, null, 2)}\n`);
  writeFileSync(path.join(app, 'atemplate', 'managed.json'), readFileSync(path.join(theirs.dir, 'atemplate', 'managed.json'), 'utf8'));
  return { from: base.ref, to: theirs.ref, files, packages };
}

export function formatUpgrade(report: UpgradeReport): string {
  const lines = [`atemplate upgrade: ${report.from.slice(0, 12)} → ${report.to.slice(0, 12)}`];
  for (const { file, result } of report.files) if (result !== 'unchanged') lines.push(`  ${result.padEnd(9)} ${file}`);
  for (const change of report.packages) lines.push(`  ${change.result.padEnd(9)} package.json ${change.key}: ${change.from ?? '無し'} → ${change.to ?? '無し'}`);
  const conflicts = report.files.filter((each) => each.result === 'conflict');
  const kept = report.packages.filter((each) => each.result === 'kept');
  if (conflicts.length > 0) lines.push('', `ぶつかったファイルが ${conflicts.length} 個ある。<<<<<<< の印を解いてから次へ進む。`);
  if (kept.length > 0) lines.push('', `package.json で変更されていた ${kept.length} 個はアプリの値を残した。新しいテンプレートの値と比較して判断する。`);
  lines.push('', '次: pnpm install && pnpm atemplate rules && pnpm atemplate doctor && pnpm check && pnpm atemplate verify');
  return lines.join('\n');
}
