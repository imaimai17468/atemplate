#!/usr/bin/env node
// atemplate:managed atemplate upgrade が更新する。直すと atemplate doctor が知らせる。
//
// atemplate/stack.json に書いたコミットの reactive-state と pstack と atemplate の実行部を atemplate/vendor/ に置く。
// package.json の preinstall から動く。依存は持たない。
//
// - pstack のスキルは .claude/skills/（Claude Code）と .agents/skills/（Codex ほか）にも置く。
//   置いたスキルの中に * だけの .gitignore を書き、git には入れない。利用者が置いた同じ名前のスキルには触れない。
// - reactive-state は npm に無い。GitHub のコミットの tarball から packages/reactive-state を取り出し、
//   pnpm の catalog: の指定を版に書き換える。中身のハッシュを stack.json と比べる。
// - Node は node_modules の下の .ts を動かさないので、vendor/ に置いて package.json の link: でつなぐ。
// - 取ってきたものは ~/.cache/atemplate（ATEMPLATE_CACHE で変えられる）に残し、次からはそこから写す。
// - ATEMPLATE_LOCAL に atemplate のリポジトリの場所を渡すと、atemplate の実行部をそこから写す（atemplate 自体の開発用）。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = process.cwd();
const STACK = path.join(ROOT, 'atemplate', 'stack.json');
const VENDOR = path.join(ROOT, 'atemplate', 'vendor');
const CACHE = process.env.ATEMPLATE_CACHE ?? path.join(homedir(), '.cache', 'atemplate');

const log = (line) => console.error(`[atemplate sync] ${line}`);

function walk(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) out.push(...walk(file, base));
    else out.push(path.relative(base, file).split(path.sep).join('/'));
  }
  return out;
}

/** ファイルの並びと中身から決まるハッシュ。tarball のバイト列は GitHub が変えることがあるので使わない。 */
export function contentHash(dir) {
  const hash = createHash('sha256');
  for (const file of walk(dir)) {
    if (file === '.atemplate-source.json') continue;
    hash.update(file);
    hash.update('\0');
    hash.update(readFileSync(path.join(dir, file)));
    hash.update('\0');
  }
  return `sha256:${hash.digest('hex')}`;
}

async function download(repo, ref) {
  const url = `https://codeload.github.com/${repo}/tar.gz/${ref}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} を取れなかった: HTTP ${response.status}`);
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-sync-'));
  const file = path.join(work, 'source.tar.gz');
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  execFileSync('tar', ['-xzf', file, '-C', work]);
  const top = readdirSync(work).find((name) => name !== 'source.tar.gz');
  if (top === undefined) throw new Error(`${url} が空だった`);
  return path.join(work, top);
}

/** pnpm-workspace.yaml の catalog と catalogs を読む。インデントだけを見る小さな読み方。 */
export function readCatalogs(text) {
  const catalogs = { default: {} };
  let section = null;
  let group = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\s+#.*$/, '');
    if (line.trim() === '' || line.trim().startsWith('#')) continue;
    const indent = line.length - line.trimStart().length;
    const match = /^\s*['"]?([^'":]+?)['"]?\s*:\s*['"]?([^'"]*?)['"]?\s*$/.exec(line);
    if (indent === 0) {
      section = match?.[1] ?? null;
      group = section === 'catalog' ? 'default' : null;
      continue;
    }
    if (match === null) continue;
    if (section === 'catalogs' && indent === 2 && match[2] === '') {
      group = match[1];
      catalogs[group] ??= {};
      continue;
    }
    if ((section === 'catalog' || section === 'catalogs') && group !== null && match[2] !== '') {
      catalogs[group][match[1]] = match[2];
    }
  }
  return catalogs;
}

export function rewriteCatalog(manifest, catalogs) {
  for (const key of ['dependencies', 'peerDependencies', 'optionalDependencies']) {
    for (const [name, spec] of Object.entries(manifest[key] ?? {})) {
      if (!spec.startsWith('catalog:')) continue;
      const group = spec.slice('catalog:'.length) || 'default';
      const version = catalogs[group]?.[name];
      if (version === undefined) throw new Error(`catalog ${group} に ${name} が無い`);
      manifest[key][name] = version;
    }
  }
  delete manifest.devDependencies;
  delete manifest.scripts;
  return manifest;
}

async function prepareReactiveState(spec) {
  const cached = path.join(CACHE, 'vendor', 'reactive-state', spec.ref);
  if (existsSync(path.join(cached, 'package.json'))) return cached;
  log(`reactive-state ${spec.ref.slice(0, 12)} を取得する`);
  const source = await download(spec.repo, spec.ref);
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-reactive-state-'));
  const pkg = path.join(source, spec.path ?? 'packages/reactive-state');
  cpSync(path.join(pkg, 'src'), path.join(work, 'src'), { recursive: true });
  for (const name of readdirSync(source)) {
    if (/^(LICENSE|NOTICE)/.test(name)) cpSync(path.join(source, name), path.join(work, name));
  }
  const catalogs = readCatalogs(readFileSync(path.join(source, 'pnpm-workspace.yaml'), 'utf8'));
  const manifest = rewriteCatalog(JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')), catalogs);
  writeFileSync(path.join(work, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  mkdirSync(path.dirname(cached), { recursive: true });
  renameSync(work, cached);
  return cached;
}

async function preparePstack(spec) {
  const cached = path.join(CACHE, 'vendor', 'pstack', spec.ref);
  if (existsSync(path.join(cached, 'skills'))) return cached;
  log(`pstack ${spec.ref.slice(0, 12)} を取得する`);
  const source = await download(spec.repo, spec.ref);
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-pstack-'));
  cpSync(path.join(source, 'skills'), path.join(work, 'skills'), { recursive: true });
  for (const name of readdirSync(source)) {
    if (/^(LICENSE|NOTICE)/.test(name) || name === 'plugin.json') cpSync(path.join(source, name), path.join(work, name));
  }
  mkdirSync(path.dirname(cached), { recursive: true });
  renameSync(work, cached);
  return cached;
}

/** スキルを置く場所。Claude Code はプロジェクトの .claude/skills/、Codex ほかは .agents/skills/ を読む。 */
export const SKILL_DIRS = ['.claude/skills', '.agents/skills'];

const MARKER = '.atemplate-source.json';

function readMarker(dir) {
  try {
    return JSON.parse(readFileSync(path.join(dir, MARKER), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * from の下のスキルを root の SKILL_DIRS に置く。marker.source が同じものだけを置き直し、上流で消えたものを片付ける。
 * 利用者が置いた同じ名前のスキルは飛ばし、その場所を返す。
 */
export function installSkills(from, root, marker) {
  const names = readdirSync(from).filter((name) => existsSync(path.join(from, name, 'SKILL.md'))).sort();
  const text = `${JSON.stringify(marker)}\n`;
  const skipped = [];
  for (const dir of SKILL_DIRS) {
    const target = path.join(root, dir);
    mkdirSync(target, { recursive: true });
    for (const name of readdirSync(target)) {
      if (readMarker(path.join(target, name))?.source === marker.source && !names.includes(name)) {
        rmSync(path.join(target, name), { recursive: true, force: true });
      }
    }
    for (const name of names) {
      const to = path.join(target, name);
      if (existsSync(to) && readMarker(to)?.source !== marker.source) {
        skipped.push(`${dir}/${name}`);
        continue;
      }
      if (existsSync(path.join(to, MARKER)) && readFileSync(path.join(to, MARKER), 'utf8') === text) continue;
      rmSync(to, { recursive: true, force: true });
      cpSync(path.join(from, name), to, { recursive: true });
      writeFileSync(path.join(to, '.gitignore'), '*\n');
      writeFileSync(path.join(to, MARKER), text);
    }
  }
  return skipped;
}

function checkHash(name, spec, dir) {
  const hash = contentHash(dir);
  if (spec.contentHash !== undefined && spec.contentHash !== hash) {
    throw new Error(
      `${name} ${spec.ref} の内容が atemplate/stack.json の contentHash と一致しない。\n  期待 ${spec.contentHash}\n  実際 ${hash}\n再取得するには ${dir} を削除する。`,
    );
  }
  return hash;
}

async function prepareAtemplate(spec) {
  const local = process.env.ATEMPLATE_LOCAL;
  if (local !== undefined && local !== '') return path.resolve(local);
  const cached = path.join(CACHE, 'vendor', 'atemplate', spec.ref);
  if (existsSync(path.join(cached, 'packages')) && existsSync(path.join(cached, 'formal'))) return cached;
  log(`atemplate ${spec.ref.slice(0, 12)} を取得する`);
  const source = await download(spec.repo, spec.ref);
  mkdirSync(path.dirname(cached), { recursive: true });
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-runtime-'));
  cpSync(path.join(source, 'packages'), path.join(work, 'packages'), { recursive: true });
  copyTree(path.join(source, 'formal'), path.join(work, 'formal'), ['node_modules']);
  rmSync(cached, { recursive: true, force: true });
  renameSync(work, cached);
  return cached;
}

/**
 * from の下を to に写し、skip に挙げた名前のディレクトリやファイルを除く。
 * 名前は from からの相対パスで見る。絶対パスで見ると、一時ディレクトリや置き場所が
 * node_modules や test の下にあるとき（ビルド環境によってはそうなる）、全体が除かれる。
 */
export function copyTree(from, to, skip) {
  cpSync(from, to, { recursive: true, filter: (file) => !path.relative(from, file).split(path.sep).some((part) => skip.includes(part)) });
}

function place(from, to, marker, skip = ['node_modules', 'test']) {
  const markerFile = path.join(to, MARKER);
  if (existsSync(markerFile) && readFileSync(markerFile, 'utf8') === `${JSON.stringify(marker)}\n`) return false;
  rmSync(to, { recursive: true, force: true });
  mkdirSync(path.dirname(to), { recursive: true });
  copyTree(from, to, skip);
  writeFileSync(markerFile, `${JSON.stringify(marker)}\n`);
  return true;
}

async function main() {
  if (!existsSync(STACK)) throw new Error(`${STACK} が無い`);
  const stack = JSON.parse(readFileSync(STACK, 'utf8'));

  const reactiveState = await prepareReactiveState(stack.reactiveState);
  const hash = checkHash('reactive-state', stack.reactiveState, reactiveState);
  // reactive-state の tsconfig.json は reactive-state のリポジトリの最上位の tsconfig.base.json を継承する。
  // vendor には packages/reactive-state しか無いので、読むツール（Durable Object をバンドルする Upwind のアダプタなど）が失敗する。
  // 実行には要らないので置かない。キャッシュと contentHash はそのままにする。
  const reactiveStateSkip = ['node_modules', 'test', 'tsconfig.json'];
  if (place(reactiveState, path.join(VENDOR, 'reactive-state'), { ref: stack.reactiveState.ref, contentHash: hash, skip: reactiveStateSkip }, reactiveStateSkip)) {
    log(`atemplate/vendor/reactive-state を ${stack.reactiveState.ref.slice(0, 12)} にした`);
  }

  if (stack.pstack !== undefined) {
    const pstack = await preparePstack(stack.pstack);
    const pstackHash = checkHash('pstack', stack.pstack, pstack);
    const vendored = path.join(VENDOR, 'pstack');
    if (place(pstack, vendored, { ref: stack.pstack.ref, contentHash: pstackHash }, [])) {
      log(`atemplate/vendor/pstack を ${stack.pstack.ref.slice(0, 12)} にした`);
    }
    const version = JSON.parse(readFileSync(path.join(vendored, 'plugin.json'), 'utf8')).version;
    const skipped = installSkills(path.join(vendored, 'skills'), ROOT, { source: 'pstack', ref: stack.pstack.ref, version });
    for (const where of skipped) log(`${where} は利用者のものなので pstack で置き換えなかった`);
  }

  const atemplate = await prepareAtemplate(stack.atemplate);
  const local = process.env.ATEMPLATE_LOCAL !== undefined && process.env.ATEMPLATE_LOCAL !== '';
  for (const name of stack.atemplate.packages) {
    const from = path.join(atemplate, 'packages', name);
    if (!existsSync(from)) throw new Error(`${from} が無い`);
    // ローカルから写すときは毎回写し直す。
    const marker = { ref: local ? `local:${Date.now()}` : stack.atemplate.ref };
    place(from, path.join(VENDOR, 'atemplate', name), marker);
  }
  // 形式検証（atemplate verify formal）の実行部。依存は atemplate verify formal が npm ci で入れる。
  const formal = path.join(atemplate, 'formal');
  if (!existsSync(formal)) throw new Error(`${formal} が無い`);
  place(formal, path.join(VENDOR, 'atemplate', 'formal'), { ref: local ? `local:${Date.now()}` : stack.atemplate.ref });
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((error) => {
    console.error(`[atemplate sync] ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  });
}
