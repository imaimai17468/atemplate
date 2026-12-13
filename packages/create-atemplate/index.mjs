#!/usr/bin/env node
// create-atemplate: reactive-state と Upwind のアプリを、atemplate の検証器と lint とスキルを配線した状態で書き出す。
// 依存を持たない JS にする。npm に出す前は GitHub から動かすので、node_modules の下で TS を動かせないため。
//
//   node index.mjs <dir> [--ref <atemplate の ref>] [--local <atemplate のリポジトリ>] [--skip-install] [--no-git]
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const REPO = 'imaimai17468/atemplate';

const log = (line) => console.error(`[create-atemplate] ${line}`);

export function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex');
}

async function resolveRemote(ref) {
  const response = await fetch(`https://api.github.com/repos/${REPO}/commits/${encodeURIComponent(ref)}`, {
    headers: { Accept: 'application/vnd.github.sha', 'User-Agent': 'create-atemplate' },
  });
  if (!response.ok) throw new Error(`${REPO} の ${ref} を解決できなかった: HTTP ${response.status}`);
  return (await response.text()).trim();
}

async function downloadRepo(sha) {
  const response = await fetch(`https://codeload.github.com/${REPO}/tar.gz/${sha}`);
  if (!response.ok) throw new Error(`${REPO}@${sha} を取れなかった: HTTP ${response.status}`);
  const work = mkdtempSync(path.join(tmpdir(), 'create-atemplate-'));
  const file = path.join(work, 'atemplate.tar.gz');
  writeFileSync(file, Buffer.from(await response.arrayBuffer()));
  execFileSync('tar', ['-xzf', file, '-C', work]);
  const top = readdirSync(work).find((name) => name !== 'atemplate.tar.gz');
  return path.join(work, top);
}

/**
 * 利用者が所有するテンプレートのファイル。生成後は利用者が編集し、atemplate upgrade の対象にしない。
 * 末尾が / のものはディレクトリ。これ以外のテンプレートのファイルはすべて managed.json に記載する。
 */
export const USER_OWNED = ['src/', '.atemplate/', 'package.json', 'gitignore', 'atemplate/managed.json'];

function templateFiles(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir).sort()) {
    if (entry === 'node_modules') continue;
    const full = path.join(dir, entry);
    const relative = path.relative(base, full).split(path.sep).join('/');
    if (relative === 'atemplate/vendor') continue;
    if (statSync(full).isDirectory()) out.push(...templateFiles(full, base));
    else out.push(relative);
  }
  return out;
}

/** managed.json の記載漏れ（unlisted）と、存在しないファイルの記載（missing）を返す。 */
export function checkManagedList(templateDir) {
  const listed = JSON.parse(readFileSync(path.join(templateDir, 'atemplate', 'managed.json'), 'utf8')).files;
  const files = templateFiles(templateDir);
  const owned = (file) => USER_OWNED.some((entry) => (entry.endsWith('/') ? file.startsWith(entry) : file === entry));
  return {
    unlisted: files.filter((file) => !owned(file) && !listed.includes(file)),
    missing: listed.filter((file) => !files.includes(file)),
  };
}

/** 書き出したアプリの管理ファイルと、その中身のハッシュを記録する。doctor と upgrade が読む。 */
export function writeManifest(dir, atemplateRef) {
  const managed = JSON.parse(readFileSync(path.join(dir, 'atemplate', 'managed.json'), 'utf8'));
  const files = {};
  for (const file of managed.files) {
    const full = path.join(dir, file);
    if (existsSync(full)) files[file] = sha256(full);
  }
  const manifest = { atemplateRef, files };
  writeFileSync(path.join(dir, 'atemplate', 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  return manifest;
}

export function copyTemplate(source, dir, atemplateRef) {
  if (existsSync(dir) && readdirSync(dir).length > 0) throw new Error(`${dir} が空でない`);
  mkdirSync(dir, { recursive: true });
  cpSync(path.join(source, 'template'), dir, { recursive: true });
  // npm は .gitignore を配らないので雛形では gitignore と書いておく。
  if (existsSync(path.join(dir, 'gitignore'))) renameSync(path.join(dir, 'gitignore'), path.join(dir, '.gitignore'));
  const stackFile = path.join(dir, 'atemplate', 'stack.json');
  const stack = JSON.parse(readFileSync(stackFile, 'utf8'));
  stack.atemplate.ref = atemplateRef;
  writeFileSync(stackFile, `${JSON.stringify(stack, null, 2)}\n`);
  const pkgFile = path.join(dir, 'package.json');
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'));
  pkg.name = path.basename(dir).toLowerCase().replace(/[^a-z0-9-]/g, '-');
  writeFileSync(pkgFile, `${JSON.stringify(pkg, null, 2)}\n`);
  return writeManifest(dir, atemplateRef);
}

/**
 * エージェントが next dev を起動すると、Next.js は AGENTS.md に自身の節を追記する。
 * 同じ節を先に書いておき、最初の検証で作業ツリーが変わらないようにする。
 */
export function writeNextAgentRules(dir) {
  const require = createRequire(path.join(dir, 'package.json'));
  let agentFiles;
  try {
    agentFiles = require('next/dist/server/lib/generate-agent-files.js');
  } catch {
    log('Next.js のエージェント向けの節を書く関数が見つからない。AGENTS.md は最初の pnpm dev で変わる');
    return;
  }
  agentFiles.writeAgentFiles(dir);
}

async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      ref: { type: 'string', default: 'main' },
      local: { type: 'string' },
      'skip-install': { type: 'boolean' },
      'no-git': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
  });
  if (values.help === true || positionals[0] === undefined) {
    console.log('使い方: create-atemplate <dir> [--ref <atemplate の ref>] [--local <atemplate のリポジトリ>] [--skip-install] [--no-git]');
    return positionals[0] === undefined && values.help !== true ? 2 : 0;
  }
  const dir = path.resolve(positionals[0]);
  let source;
  let ref;
  if (values.local !== undefined) {
    source = path.resolve(values.local);
    ref = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: source, encoding: 'utf8' }).trim();
  } else {
    ref = await resolveRemote(values.ref);
    log(`atemplate ${ref.slice(0, 12)} を取得する`);
    source = await downloadRepo(ref);
  }
  try {
    copyTemplate(source, dir, ref);
  } finally {
    // 取ってきたリポジトリは写した後は使わない。--local のときは利用者のリポジトリなので消さない。
    if (values.local === undefined) rmSync(path.dirname(source), { recursive: true, force: true });
  }
  log(`${dir} に生成した（atemplate ${ref.slice(0, 12)}）`);

  if (values['skip-install'] !== true) {
    const env = values.local === undefined ? process.env : { ...process.env, ATEMPLATE_LOCAL: source };
    log('reactive-state と atemplate の実行部を atemplate/vendor/ に置く');
    execFileSync(process.execPath, ['atemplate/bin/sync.mjs'], { cwd: dir, stdio: 'inherit', env });
    log('依存をインストールする');
    execFileSync('pnpm', ['install'], { cwd: dir, stdio: 'inherit', env });
    log('ルールを Claude Code・Cursor・Codex の配置先に出力する');
    execFileSync(process.execPath, ['atemplate/vendor/atemplate/cli/src/cli.ts', 'rules'], { cwd: dir, stdio: 'inherit', env });
    // 最初の pnpm dev やビルドが書く生成物を最初のコミットに含める。含めないと、最初の atemplate ready が
    // 「実行中に作業ツリーが変わった」で失敗し、全検証をもう一度実行することになる。
    log('reactive-state の生成物（.reactive/ と生成ルート）を作る');
    execFileSync('pnpm', ['build'], { cwd: dir, stdio: 'inherit', env });
    writeNextAgentRules(dir);
  }
  if (values['no-git'] !== true) {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    // 依存のインストール（prepare）は git init より前に実行されるため、ここでも pre-push フックを有効にする。
    execFileSync('git', ['config', 'core.hooksPath', 'atemplate/hooks'], { cwd: dir });
    execFileSync('git', ['add', '-A'], { cwd: dir });
    execFileSync('git', ['-c', 'user.name=create-atemplate', '-c', 'user.email=create-atemplate@localhost', 'commit', '-qm', 'create-atemplate'], { cwd: dir });
  }
  console.log(
    [
      '',
      `cd ${path.relative(process.cwd(), dir) || '.'}`,
      'pnpm atemplate doctor     # バージョン、pstack、管理ファイルの確認',
      'pnpm dev               # reactive dev',
      'pnpm atemplate verify     # 全検証の実行',
    ].join('\n'),
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}` || process.argv[1]?.endsWith('create-atemplate')) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`[create-atemplate] ${error instanceof Error ? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
