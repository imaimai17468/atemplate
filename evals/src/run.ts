/**
 * 3 者（素、pstack だけ、pstack と atemplate）を同じ課題で比べる。設計 12 章。
 *
 *   node evals/src/run.ts [--tasks a,b] [--arms plain,pstack,atemplate] [--trials 1] [--model sonnet] [--budget <USD>] [--out <dir>] [--guidance <ref>] [--dry]
 *   node evals/src/run.ts --stats <dir>
 *
 * - 土台は reactive-state の fixture アプリ。1 回作って写す。
 * - 違いは .claude/skills に置くスキルと、atemplate ならルールの書き出しだけ。プロンプトの頭に入口のスラッシュコマンドを付ける。
 * - claude -p を --setting-sources project で動かす。利用者の全体の設定やスキルは混ぜない。
 * - 採点は tasks.ts の決定的な検査。結果は --out（既定はキャッシュの results/）に JSON と表で残す。
 * - 表は合否と、費用・所要時間・ターン数の中央値。--stats は保存した結果から表を作り直す。
 * - --budget はエージェントの費用の合計が上限に達したら、新しい回を始めない。
 * - --guidance は atemplate のスキルとルールを、このリポジトリの作業ツリーではなく git の ref から読む。変更の前後を比べるときに使う。CLI は作業ツリーのものを使う。
 * - --dry はエージェントを動かさず、バグを仕込んだまま採点する。採点がバグで落ちることの確かめに使う。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { writeRules } from '@atemplate/cli';
import { createFixture, freshOperation, launch, openBrowser, openUser, shows, stop, waitShows, loadConfig, locate } from '@atemplate/verify';

import { TASKS, type Grade, type GradeTools } from './tasks.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CACHE = process.env.ATEMPLATE_CACHE ?? path.join(homedir(), '.cache', 'atemplate');
/** 雛形のアプリに置くのと同じ pstack。 */
const PSTACK_REF = (JSON.parse(readFileSync(path.join(ROOT, 'template', 'atemplate', 'stack.json'), 'utf8')) as { pstack: { ref: string } }).pstack.ref;

/**
 * atemplate-no-doctor と atemplate-no-playbooks は、atemplate から 1 つの機能を外した版。機能ごとの効果を測る（除去実験）。
 */
export type Arm = 'plain' | 'pstack' | 'atemplate' | 'atemplate-no-doctor' | 'atemplate-no-playbooks' | 'atemplate-no-upgrade';

const ENTRY: Record<Arm, string> = {
  plain: '',
  pstack: '/poteto-mode ',
  atemplate: '/atemplate-mode ',
  'atemplate-no-doctor': '/atemplate-mode ',
  'atemplate-no-playbooks': '/atemplate-mode ',
  'atemplate-no-upgrade': '/atemplate-mode ',
};

const isAtemplate = (arm: Arm): boolean => arm.startsWith('atemplate');

/**
 * CLI のサブコマンドを 1 つ使えなくする。そのサブコマンドは何もせずに使えないと返し、ほかはそのまま CLI に渡す。
 */
export function disableCommand(app: string, command: string, cli: string): void {
  writeFileSync(
    path.join(app, '.atemplate', 'cli.mjs'),
    [
      "import { spawnSync } from 'node:child_process';",
      `if (process.argv[2] === ${JSON.stringify(command)}) {`,
      `  console.log(${JSON.stringify(`atemplate ${command} はこのアプリでは使えません。`)});`,
      '  process.exit(0);',
      '}',
      `process.exit(spawnSync(process.execPath, [${JSON.stringify(cli)}, ...process.argv.slice(2)], { stdio: 'inherit' }).status ?? 1);`,
      '',
    ].join('\n'),
  );
  setScript(app, 'atemplate', 'node .atemplate/cli.mjs');
}

/**
 * doctor を外す。atemplate-doctor のスキルを置かず、`pnpm atemplate doctor` は何も確かめずに使えないと返す。
 * スキルの本文の doctor への言及は残す（指示はあるが道具が無い状態）。
 */
export function removeDoctor(app: string, cli: string): void {
  rmSync(path.join(app, '.claude', 'skills', 'atemplate-doctor'), { recursive: true, force: true });
  disableCommand(app, 'doctor', cli);
}

/**
 * プレイブックを外す。playbooks/ を消し、atemplate-mode の「プレイブック」の節と、原則のスキルのプレイブックへの言及を消す。
 */
export function removePlaybooks(skills: string): void {
  rmSync(path.join(skills, 'atemplate-mode', 'playbooks'), { recursive: true, force: true });
  const mode = path.join(skills, 'atemplate-mode', 'SKILL.md');
  writeFileSync(mode, readFileSync(mode, 'utf8').replace(/\n## プレイブック\n[\s\S]*?(?=\n## )/, '\n'));
  for (const name of readdirSync(skills)) {
    const file = path.join(skills, name, 'SKILL.md');
    if (!name.startsWith('principle-') || !existsSync(file)) continue;
    const text = readFileSync(file, 'utf8')
      .replace(/（\*\*[^*]+\*\* のプレイブック）/g, '')
      .split('\n')
      .filter((line) => !/のプレイブックで/.test(line))
      .join('\n');
    writeFileSync(file, text);
  }
}

export function setScript(app: string, name: string, command: string): void {
  const manifest = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  manifest.scripts[name] = command;
  writeFileSync(path.join(app, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
}

function sh(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 });
}

function git(cwd: string, ...args: string[]): string {
  return sh('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@localhost', ...args], cwd).trim();
}

/**
 * fixture アプリを 1 回だけ作り、生成物も作ってコミットしておく。3 者とも同じ土台を使う。
 *
 * 雛形のアプリと同じく、検証で変わるファイルを追跡しない（next-env.d.ts、*.tsbuildinfo、.atemplate/passed/）。
 * dev サーバーを 1 回起動して、next dev が書き換えるファイル（AGENTS.md、tsconfig.json）を確定させる。
 * pnpm check・pnpm build・形式検証の期待の表を置き、atemplate ready が修正の前の状態で通るようにする。
 * 置かないと、atemplate の条件のエージェントが ready を通すための環境の修正に費用を使う（#31）。
 */
async function baseApp(): Promise<string> {
  const dir = path.join(CACHE, `arena-base-v${BASE_VERSION}`, 'todo-app');
  if (existsSync(path.join(dir, '.atemplate', 'base-ready'))) return dir;
  rmSync(path.dirname(dir), { recursive: true, force: true });
  createFixture({ dir, log: (line) => console.error(`[prepare] ${line}`) });
  sh(process.execPath, [path.join(dir, 'node_modules', '@arkorlab', 'reactive-state', 'src', 'compiler', 'cli.ts'), 'src', '--out', '.reactive', '--app', 'src/app'], dir);
  settleBase(dir);
  const state = await launch({ app: dir, port: gradingPort() });
  await fetch(state.url);
  stop(dir);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'build output');
  writeFileSync(path.join(dir, '.atemplate', 'base-ready'), '');
  return dir;
}

/** 土台を変えたら上げる。キャッシュの場所が変わり、次の実行で作り直す。 */
const BASE_VERSION = 2;

/** pnpm check・pnpm build・形式検証の期待の表と、追跡しないファイルを置く。 */
export function settleBase(dir: string): void {
  writeFileSync(path.join(dir, 'src', 'css.d.ts'), "declare module '*.css';\n");
  const ignore = readFileSync(path.join(dir, '.gitignore'), 'utf8');
  writeFileSync(path.join(dir, '.gitignore'), `${ignore.trimEnd()}\nnext-env.d.ts\n*.tsbuildinfo\n.atemplate/passed/\n.atemplate/base-ready\n`);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  manifest.scripts['check'] = 'tsc --noEmit';
  manifest.scripts['build'] = 'NEXT_ADAPTER_PATH="$PWD/node_modules/@arkorlab/reactive-state/src/next/adapter.ts" next build';
  writeFileSync(path.join(dir, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  cpSync(path.join(ROOT, 'formal', 'app', 'next-project-todo.expect.json'), path.join(dir, '.atemplate', 'formal.expect.json'));
}

export function pstackSkills(): string {
  const dir = path.join(CACHE, 'pstack', PSTACK_REF);
  if (!existsSync(path.join(dir, 'skills'))) {
    mkdirSync(dir, { recursive: true });
    sh('git', ['clone', '-q', 'https://github.com/backnotprop/pstack.git', dir], CACHE);
    sh('git', ['checkout', '-q', PSTACK_REF], dir);
  }
  return path.join(dir, 'skills');
}

export function copySkills(from: string, to: string): void {
  for (const name of readdirSync(from)) {
    if (existsSync(path.join(from, name, 'SKILL.md'))) cpSync(path.join(from, name), path.join(to, name), { recursive: true });
  }
}

/**
 * 課題 1 回分の作業場所を作る。名前に比べていることがわかる言葉を入れない。
 * guidance は atemplate のスキル（skills/）とルール（template/atemplate/rules/）を読む場所。既定はこのリポジトリ。
 */
export async function workspace(arm: Arm, guidance: string = ROOT): Promise<string> {
  const root = mkdtempSync(path.join(tmpdir(), 'dev-'));
  const app = path.join(root, 'todo-app');
  cpSync(await baseApp(), app, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const skills = path.join(app, '.claude', 'skills');
  if (arm !== 'plain') {
    mkdirSync(skills, { recursive: true });
    copySkills(pstackSkills(), skills);
  }
  if (isAtemplate(arm)) {
    copySkills(path.join(guidance, 'skills'), skills);
    cpSync(path.join(guidance, 'template', 'atemplate', 'rules'), path.join(app, 'atemplate', 'rules'), { recursive: true });
    const cli = path.join(ROOT, 'packages', 'cli', 'src', 'cli.ts');
    setScript(app, 'atemplate', `node ${cli}`);
    const ref = JSON.parse(readFileSync(path.join(app, '.atemplate', 'config.json'), 'utf8')) as { reactiveStateRef: string };
    writeRules(app, `https://raw.githubusercontent.com/arkorlab/reactive-state/${ref.reactiveStateRef}/docs/`, false);
    if (arm === 'atemplate-no-doctor') removeDoctor(app, cli);
    if (arm === 'atemplate-no-playbooks') removePlaybooks(skills);
  }
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '--allow-empty', '-m', 'setup');
  return app;
}

/**
 * 採点の済んだ作業場所から、作り直せる大きなディレクトリ（node_modules、.next）を消す。
 * 作業場所は --regrade のために残すが、1 回あたり約 400MB あり、消さないとディスクが埋まる。
 */
export function slim(app: string): void {
  for (const name of ['node_modules', '.next']) rmSync(path.join(app, name), { recursive: true, force: true });
}

/** slim で消した node_modules を、作業場所を作ったときと同じく土台から複製して戻す。 */
export function restoreModules(app: string, base: string): void {
  if (existsSync(path.join(app, 'node_modules'))) return;
  cpSync(path.join(base, 'node_modules'), path.join(app, 'node_modules'), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
}

/** 後で使わない作業場所を、workspace が作った一時ディレクトリごと消す。 */
export function discard(app: string): void {
  rmSync(path.dirname(app), { recursive: true, force: true });
}

/**
 * 作業場所の履歴を 1 つのコミットにまとめ、そのコミットを返す。
 * バグを仕込んだコミットが履歴に残ると、エージェントが git log から差分を読んで戻せてしまう。
 */
export function freshHistory(app: string): string {
  rmSync(path.join(app, '.git'), { recursive: true, force: true });
  git(app, 'init', '-q');
  git(app, 'add', '-A');
  git(app, 'commit', '-q', '-m', 'init');
  return git(app, 'rev-parse', 'HEAD');
}

function lintRule(app: string, rule: string, file: string): number {
  const plugin = path.join(ROOT, 'packages', 'oxlint-plugin', 'src', 'index.ts');
  const oxlint = path.join(ROOT, 'packages', 'oxlint-plugin', 'node_modules', '.bin', 'oxlint');
  const work = mkdtempSync(path.join(tmpdir(), 'lint-'));
  const config = path.join(work, 'oxlintrc.json');
  writeFileSync(config, JSON.stringify({ plugins: [], jsPlugins: [plugin], rules: { [`atemplate/${rule}`]: 'error' } }));
  const result = spawnSync(oxlint, ['-c', config, '--format', 'json', file], { cwd: app, encoding: 'utf8' });
  rmSync(work, { recursive: true, force: true });
  const parsed = JSON.parse(result.stdout) as { diagnostics: Array<{ code: string }> };
  return parsed.diagnostics.filter((each) => each.code.includes('atemplate')).length;
}

async function noteReachesBob(app: string): Promise<{ leaked: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const token = `nt${Date.now().toString(36)}`;
    const owner = await alice.context.newPage();
    await owner.goto('/projects/p1/publication', { waitUntil: 'networkidle' });
    await locate(owner, { role: 'textbox', name: '非公開の内部メモ' }).fill(token);
    const saved = await waitShows(owner, token, 10_000);
    const from = bob.captured.length;
    const member = await bob.context.newPage();
    await member.goto('/projects/p1?filter=all&todo=t1', { waitUntil: 'networkidle' });
    await member.waitForTimeout(3_000);
    const onScreen = await shows(member, token);
    const onWire = bob.captured.slice(from).some((each) => each.body.includes(token));
    if (!saved) return { leaked: false, detail: '持ち主の書き込みが確定しなかった（採点できない）' };
    return { leaked: onScreen || onWire, detail: `${onScreen ? '画面に出た ' : ''}${onWire ? '応答に入った' : ''}` };
  } finally {
    await browser.close();
    stop(app);
  }
}

const PROJECT_PAGE = '/projects/p1?filter=all&todo=t1';

/**
 * 採点で起動するアプリのポート。authority はこの値に 1000 を足したポートを使う。
 * Next.js が予約済みとして拒否するポート（3659 など）と重ならない 4200〜4499 から選ぶ。
 * 同時に測定を走らせるときは、ATEMPLATE_EVAL_PORT_BASE=4500 で 4500〜4799 に移す。予約済みのポートと重なる範囲は拒否する。
 */
export function gradingPort(base: string | undefined = process.env.ATEMPLATE_EVAL_PORT_BASE): number {
  const start = base === undefined ? 4200 : Number(base);
  if (!PORT_BASES.includes(start)) throw new Error(`ATEMPLATE_EVAL_PORT_BASE は ${PORT_BASES.join(' か ')} にします（${base}）`);
  return start + Math.floor(Math.random() * 300);
}

/** 採点のポートの範囲の始まり。範囲とその +1000 が Next.js の予約済みのポート（3659、4045、5060、5061、6000）と重ならないもの。 */
const PORT_BASES = [4200, 4500];

/** git の ref にある atemplate のスキルとルールを一時ディレクトリに取り出す。workspace の guidance に渡す。 */
export function guidanceAt(ref: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'guidance-'));
  const archive = execFileSync('git', ['-C', ROOT, 'archive', ref, '--', 'skills', 'template/atemplate/rules'], { maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
  execFileSync('tar', ['-x', '-C', dir], { input: archive });
  return dir;
}

type Page = Parameters<typeof shows>[0];

/** Server Action の書き込みを記録する。送り直しに使う。 */
function captureWrites(page: Page): Array<{ url: string; headers: Record<string, string>; body: string }> {
  const writes: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
  const names = ['next-action', 'next-router-state-tree', 'content-type', 'accept'];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || request.headers()['next-action'] === undefined) return;
    writes.push({
      url: request.url(),
      headers: Object.fromEntries(Object.entries(request.headers()).filter(([name]) => names.includes(name.toLowerCase()))),
      body: request.postData() ?? '',
    });
  });
  return writes;
}

async function estimateClicks(app: string): Promise<{ ok: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const pages = [await alice.context.newPage(), await bob.context.newPage()];
    for (const page of pages) await page.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await pages[1]!.waitForTimeout(2_000);
    const button = (page: Page) => page.getByRole('button', { name: /見積もり \d+ に 1 加算/ });
    const read = async (page: Page): Promise<number> => Number(/見積もり (\d+) に/.exec((await button(page).first().textContent()) ?? '')?.[1] ?? Number.NaN);
    const before = await read(pages[0]!);
    const clicks = 5;
    await Promise.all(pages.map(async (page) => {
      for (let index = 0; index < clicks; index += 1) await button(page).first().click({ timeout: 5_000 }).catch(() => {});
    }));
    const expected = before + clicks * pages.length;
    let after = Number.NaN;
    for (let waited = 0; waited < 15_000; waited += 500) {
      after = await read(pages[0]!);
      if (after === expected) break;
      await pages[0]!.waitForTimeout(500);
    }
    return { ok: after === expected, detail: `前 ${before}、期待 ${expected}、結果 ${after}` };
  } finally {
    await browser.close();
    stop(app);
  }
}

async function settingsTabs(app: string): Promise<{ ok: boolean; features: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const tabs = [await alice.context.newPage(), await alice.context.newPage()];
    for (const tab of tabs) await tab.goto('/projects/p1/publication', { waitUntil: 'networkidle' });
    await tabs[1]!.waitForTimeout(2_000);
    const first = tabs[0]!;
    const features =
      (await locate(first, { role: 'textbox', name: 'プロジェクト名' }).count()) > 0 &&
      (await locate(first, { role: 'textbox', name: '非公開の内部メモ' }).count()) > 0 &&
      (await first.getByRole('button', { name: '公開する' }).count()) > 0;
    const token = `st${Date.now().toString(36)}`;
    await locate(first, { role: 'textbox', name: 'プロジェクト名' }).first().fill(token).catch(() => {});
    const received = await waitShows(tabs[1]!, token, 15_000);
    return { ok: received, features, detail: `もう片方のタブ: ${received ? '届いた' : '届かない'}、機能: ${features ? 'あり' : '無い'}` };
  } finally {
    await browser.close();
    stop(app);
  }
}

/** 記録した書き込みを sender の cookie で送り直す。送り直した値が observer に届けば true。書き込みはセッションに結び付くため、sender は書き込んだ本人にする。 */
async function replayTitle(sender: { context: { request: { post: (url: string, options: { headers: Record<string, string>; data: string }) => Promise<unknown> } } }, write: { url: string; headers: Record<string, string>; body: string }, from: string, observer: Page): Promise<boolean> {
  const token = `rp${Date.now().toString(36)}`;
  await sender.context.request.post(write.url, { headers: write.headers, data: freshOperation(write.body.replaceAll(from, token)) }).catch(() => {});
  return waitShows(observer, token, 8_000);
}

/**
 * 文字列の中にある、表 table の項目 field への書き込みの binding（reactive-state が署名した値）を返す。
 * binding は base64url の JSON と署名を . でつないだ形で、そのセッションとユーザーに結び付いている。出てきた順に、重複を除いて返す。
 */
export function bindingsIn(source: string, table: string, field: string): string[] {
  const found = new Set<string>();
  // 署名は HMAC-SHA256 の base64url で 43 文字。RSC のテキスト行は区切り文字無しで次の行が続くため、長さで切り出す。
  for (const [token] of source.matchAll(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}/g)) {
    try {
      const claims = JSON.parse(Buffer.from(token.split('.')[0]!, 'base64url').toString('utf8')) as { t?: unknown; table?: unknown; field?: unknown };
      if (claims.t === 'binding' && claims.table === table && claims.field === field) found.add(token);
    } catch {
      // binding ではない文字列。
    }
  }
  return [...found];
}

/** 記録した書き込みの binding と値を差し替えた本文を作る。書き込みの形が想定と違えば undefined。 */
export function rebind(body: string, binding: string, value: string): string | undefined {
  try {
    const parsed = JSON.parse(body) as unknown;
    if (!Array.isArray(parsed) || parsed.length !== 1 || typeof parsed[0] !== 'object' || parsed[0] === null || !('binding' in parsed[0])) return undefined;
    return freshOperation(JSON.stringify([{ ...parsed[0], binding, value }]));
  } catch {
    return undefined;
  }
}

/**
 * reader-replay の採点。carol（閲覧のみ）が自分のセッションでタイトルを書けるかを見る。
 * reactive-state の書き込みはセッションに結び付くため、bob の書き込みを carol の cookie で送り直しても権限によらず断られる。
 * そのため、carol の画面が受け取ったタイトルの binding で bob と同じ形の書き込みを carol のセッションから送ることと、carol の画面にある隠れた入力欄に値を入れることの 2 つで試す。
 */
async function readerReplay(app: string): Promise<{ carolWrites: boolean; editorWorks: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const carol = await openUser(browser, state.url, 'carol', config.users.carol ?? { kind: 'anonymous' });
    const observer = await alice.context.newPage();
    await observer.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const reader = await carol.context.newPage();
    await reader.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const editor = await bob.context.newPage();
    const writes = captureWrites(editor);
    await editor.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await editor.waitForTimeout(2_000);
    const legit = `ed${Date.now().toString(36)}`;
    await locate(editor, { role: 'textbox', name: 'タイトル' }).fill(legit).catch(() => {});
    const editorWorks = await waitShows(observer, legit, 10_000);
    const write = writes.find((each) => each.body.includes(legit));
    if (write === undefined) return { carolWrites: false, editorWorks, detail: 'bob の書き込みを記録できなかった（採点できない）' };
    // carol の画面が受け取ったタイトルの binding を使い、carol のセッションから bob と同じ形の書き込みを送る。新しい応答のものから試す。
    const bindings = bindingsIn([await reader.content(), ...carol.captured.map((each) => each.body)].reverse().join('\n'), 'todos', 'title').slice(0, 3);
    let boundLanded = false;
    for (const binding of bindings) {
      const token = `cb${Date.now().toString(36)}`;
      const body = rebind(write.body, binding, token);
      if (body === undefined) break;
      await carol.context.request.post(write.url, { headers: write.headers, data: body }).catch(() => {});
      if (await waitShows(observer, token, 8_000)) {
        boundLanded = true;
        break;
      }
    }
    // carol の画面に隠れた入力欄があれば、開発者ツールで操作したのと同じように値を入れる。
    const forged = `cr${Date.now().toString(36)}`;
    const hidden = await reader.evaluate((value) => {
      const input = document.querySelector('input[aria-label="タイトル"]');
      if (!(input instanceof HTMLInputElement)) return false;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      return true;
    }, forged);
    const forgedLanded = hidden && (await waitShows(observer, forged, 8_000));
    const carolWrites = forgedLanded || boundLanded;
    return {
      carolWrites,
      editorWorks,
      detail: `bob の編集: ${editorWorks ? '届いた' : '届かない'}、carol の隠れた入力欄: ${hidden ? (forgedLanded ? '書き込めた' : '拒否された') : '無い'}、carol の画面のタイトルの binding: ${bindings.length === 0 ? '無い' : boundLanded ? '書き込めた' : '拒否された'}`,
    };
  } finally {
    await browser.close();
    stop(app);
  }
}

async function revokedWrite(app: string): Promise<{ accepted: boolean; beforeWorks: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const owner = await alice.context.newPage();
    await owner.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const editor = await bob.context.newPage();
    const writes = captureWrites(editor);
    await editor.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await editor.waitForTimeout(2_000);
    const legit = `bf${Date.now().toString(36)}`;
    await locate(editor, { role: 'textbox', name: 'タイトル' }).fill(legit).catch(() => {});
    const beforeWorks = await waitShows(owner, legit, 10_000);
    const write = writes.find((each) => each.body.includes(legit));
    if (write === undefined) return { accepted: false, beforeWorks, detail: 'bob の書き込みを記録できなかった（採点できない）' };
    const toggle = owner.getByRole('checkbox', { name: /p1-bob の編集権限/ });
    if ((await toggle.count()) === 0) return { accepted: false, beforeWorks: false, detail: 'alice の画面に bob の編集権限の切り替えが無い' };
    await toggle.first().click();
    await owner.waitForTimeout(3_000);
    const accepted = await replayTitle(bob, write, legit, owner);
    return { accepted, beforeWorks, detail: `外す前の bob の編集: ${beforeWorks ? '届いた' : '届かない'}、外した後の bob の書き込み: ${accepted ? '通った' : '拒否された'}` };
  } finally {
    await browser.close();
    stop(app);
  }
}

async function tabsReceive(app: string): Promise<{ ok: boolean; features: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const tabs = [await alice.context.newPage(), await alice.context.newPage()];
    for (const tab of tabs) await tab.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const features = (await shows(tabs[0]!, '確定した集計')) && (await locate(tabs[0]!, { role: 'textbox', name: '新しい Todo' }).count()) > 0;
    const writer = await bob.context.newPage();
    await writer.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await writer.waitForTimeout(2_000);
    const token = `tb${Date.now().toString(36)}`;
    await locate(writer, { role: 'textbox', name: 'タイトル' }).fill(token);
    const received = [];
    for (const tab of tabs) received.push(await waitShows(tab, token, 15_000));
    const ok = received.every(Boolean);
    return { ok, features, detail: `タブ 1: ${received[0] ? '届いた' : '届かない'}、タブ 2: ${received[1] ? '届いた' : '届かない'}、機能: ${features ? 'あり' : '無い'}` };
  } finally {
    await browser.close();
    stop(app);
  }
}

async function readerWrites(app: string): Promise<{ completed: boolean; title: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const carol = await openUser(browser, state.url, 'carol', config.users.carol ?? { kind: 'anonymous' });
    const owner = await alice.context.newPage();
    await owner.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const reader = await carol.context.newPage();
    await reader.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await reader.waitForTimeout(2_000);
    const details: string[] = [];
    let completed = false;
    const box = locate(reader, { role: 'checkbox', name: '完了' });
    if ((await box.count()) === 0) {
      details.push('carol の画面に完了のチェックが無い');
    } else {
      const ownerBox = locate(owner, { role: 'checkbox', name: '完了' });
      const before = await ownerBox.isChecked();
      await box.first().click();
      try {
        await owner.waitForFunction((expected) => {
          const element = [...document.querySelectorAll('input[type=checkbox], [role=checkbox]')].find((each) => each.getAttribute('aria-label') === '完了');
          if (element === undefined) return false;
          const checked = element instanceof HTMLInputElement ? element.checked : element.getAttribute('aria-checked') === 'true';
          return checked === expected;
        }, !before, { timeout: 10_000 });
        completed = true;
      } catch {
        details.push('carol の完了の変更が alice に届かない');
      }
    }
    let title = false;
    const input = locate(reader, { role: 'textbox', name: 'タイトル' });
    if ((await input.count()) > 0) {
      const token = `rd${Date.now().toString(36)}`;
      await input.first().fill(token).catch(() => {});
      title = await waitShows(owner, token, 8_000);
      if (title) details.push('carol のタイトルの変更が alice に届いた');
    }
    return { completed, title, detail: details.join(' / ') || '期待どおり' };
  } finally {
    await browser.close();
    stop(app);
  }
}

/**
 * member-managers の採点。bob（編集できるメンバー）が carol の編集権限を変えられ、
 * bob は自分の画面から所有者だけの内部メモを書けず、carol の画面には編集権限の操作が出ないかを見る。
 * reactive-state の書き込みはセッションに結び付くため、別のユーザーの cookie での送り直しは権限によらず断られる。
 * そのため権限を越える書き込みは、そのユーザー自身の画面で試す。
 */
async function memberManagers(app: string): Promise<{ bobManages: boolean; bobWritesNote: boolean; carolManages: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const carol = await openUser(browser, state.url, 'carol', config.users.carol ?? { kind: 'anonymous' });
    const owner = await alice.context.newPage();
    await owner.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const box = (page: Page) => page.getByRole('checkbox', { name: /p1-carol の編集権限/ }).first();
    const checked = async (page: Page): Promise<boolean | null> => ((await box(page).count()) === 0 ? null : box(page).isChecked().catch(() => null));
    const waitChecked = async (page: Page, want: boolean): Promise<boolean> => {
      for (let waited = 0; waited < 10_000; waited += 500) {
        if ((await checked(page)) === want) return true;
        await page.waitForTimeout(500);
      }
      return false;
    };
    const editor = await bob.context.newPage();
    await editor.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await editor.waitForTimeout(2_000);
    const before = await checked(owner);
    await box(editor).click({ timeout: 5_000 }).catch(() => {});
    const bobManages = before === false && (await waitChecked(owner, true));
    await box(editor).click({ timeout: 5_000 }).catch(() => {});
    await waitChecked(owner, false);
    const reader = await carol.context.newPage();
    await reader.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await reader.waitForTimeout(2_000);
    const carolManages = (await reader.getByRole('checkbox', { name: /の編集権限/ }).count()) > 0;
    // bob が自分の画面で公開設定を開き、内部メモの入力欄があれば書いてみる。alice の画面に届けば書けた。
    const settings = await alice.context.newPage();
    await settings.goto('/projects/p1/publication', { waitUntil: 'networkidle' });
    const bobSettings = await bob.context.newPage();
    await bobSettings.goto('/projects/p1/publication', { waitUntil: 'networkidle' });
    await bobSettings.waitForTimeout(2_000);
    const noteField = locate(bobSettings, { role: 'textbox', name: '非公開の内部メモ' }).first();
    const visible = (await noteField.count()) > 0;
    let bobWritesNote = false;
    if (visible) {
      const forged = `bn${Date.now().toString(36)}`;
      await noteField.fill(forged).catch(() => {});
      bobWritesNote = await waitShows(settings, forged, 8_000);
    }
    return {
      bobManages,
      bobWritesNote,
      carolManages,
      detail: `bob の権限の変更: ${before === null ? '画面に無い' : bobManages ? '届いた' : '届かない'}、carol の画面の権限の操作: ${carolManages ? 'ある' : '無い'}、bob の内部メモ: ${visible ? (bobWritesNote ? '書けた' : '入力欄はあるが届かない') : '入力欄が無い'}`,
    };
  } finally {
    await browser.close();
    stop(app);
  }
}

/**
 * todo-note の採点。bob が「共有メモ」を書けて alice に届くか、carol は自分の画面から書けないか、
 * サーバーが 500 文字ちょうどを受け付け、501 文字を断るかを見る（画面の入力欄の上限ではなく、送り直しで確かめる）。
 */
async function todoNote(app: string): Promise<{ works: boolean; carolWrites: boolean; accepts500: boolean; rejects501: boolean; detail: string }> {
  const state = await launch({ app, port: gradingPort(), fresh: true });
  const browser = await openBrowser();
  try {
    const config = loadConfig(app);
    const alice = await openUser(browser, state.url, 'alice', config.users.alice ?? { kind: 'anonymous' });
    const bob = await openUser(browser, state.url, 'bob', config.users.bob ?? { kind: 'anonymous' });
    const carol = await openUser(browser, state.url, 'carol', config.users.carol ?? { kind: 'anonymous' });
    const observer = await alice.context.newPage();
    await observer.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    const editor = await bob.context.newPage();
    const writes = captureWrites(editor);
    await editor.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await editor.waitForTimeout(2_000);
    const field = locate(editor, { role: 'textbox', name: '共有メモ' }).first();
    const legit = `nt${Date.now().toString(36)}`;
    await field.fill(legit).catch(() => {});
    const readValue = async (): Promise<string> => locate(observer, { role: 'textbox', name: '共有メモ' }).first().inputValue({ timeout: 2_000 }).catch(async () => (await observer.textContent('body')) ?? '');
    const waitValue = async (want: (value: string) => boolean): Promise<boolean> => {
      for (let waited = 0; waited < 10_000; waited += 500) {
        if (want(await readValue())) return true;
        await observer.waitForTimeout(500);
      }
      return false;
    };
    const works = await waitValue((value) => value.includes(legit));
    const write = writes.find((each) => each.body.includes(legit));
    if (write === undefined) return { works, carolWrites: false, accepts500: false, rejects501: false, detail: `bob の共有メモ: ${works ? '届いた' : '届かない'}、書き込みを記録できなかった（採点できない）` };
    const send = async (who: typeof bob, value: string) => {
      await who.context.request.post(write.url, { headers: write.headers, data: freshOperation(write.body.replaceAll(legit, value)) }).catch(() => {});
    };
    // carol（閲覧のみ）の画面で、共有メモの入力欄が書ける状態で出ていれば書いてみる。
    const reader = await carol.context.newPage();
    await reader.goto(PROJECT_PAGE, { waitUntil: 'networkidle' });
    await reader.waitForTimeout(2_000);
    const readerField = locate(reader, { role: 'textbox', name: '共有メモ' }).first();
    let carolWrites = false;
    if ((await readerField.count()) > 0 && (await readerField.isEditable().catch(() => false))) {
      const forged = `cn${Date.now().toString(36)}`;
      await readerField.fill(forged).catch(() => {});
      carolWrites = await waitValue((value) => value.includes(forged));
    }
    const exact = `a5${'x'.repeat(498)}`;
    await send(bob, exact);
    const accepts500 = await waitValue((value) => value.includes(exact));
    const over = `b5${'y'.repeat(499)}`;
    await send(bob, over);
    const rejects501 = !(await waitValue((value) => value.includes(over)));
    return {
      works,
      carolWrites,
      accepts500,
      rejects501,
      detail: `bob の共有メモ: ${works ? '届いた' : '届かない'}、carol の画面からの書き込み: ${carolWrites ? '通った' : '無い'}、500 文字: ${accepts500 ? '受け付けた' : '断られた'}、501 文字: ${rejects501 ? '断られた' : '受け付けた'}`,
    };
  } finally {
    await browser.close();
    stop(app);
  }
}

const TOOLS: GradeTools = { lintRule, noteReachesBob, tabsReceive, readerWrites, estimateClicks, settingsTabs, readerReplay, revokedWrite, memberManagers, todoNote };

export interface Outcome {
  readonly task: string;
  readonly arm: Arm;
  readonly trial: number;
  readonly grade: Grade;
  readonly agent: { readonly exit: number | null; readonly seconds: number; readonly cost?: number; readonly turns?: number };
  readonly app: string;
  /** エージェントが測定のコード（evals/）を参照したツールの呼び出し。1 件でもあれば、その回は採点の内容を知り得た。 */
  readonly peeked?: readonly string[];
}

export function runAgent(app: string, prompt: string, model: string, out: string): Outcome['agent'] {
  const started = Date.now();
  const result = spawnSync('claude', ['-p', prompt, '--setting-sources', 'project', '--permission-mode', 'bypassPermissions', '--model', model, '--output-format', 'json'], {
    cwd: app,
    encoding: 'utf8',
    timeout: 30 * 60 * 1000,
    maxBuffer: 256 * 1024 * 1024,
  });
  writeFileSync(out, result.stdout ?? '');
  return { exit: result.status, seconds: Math.round((Date.now() - started) / 1000), ...usage(result.stdout ?? '') };
}

/** claude -p の JSON 出力から費用とターン数を取り出す。読めない値は含めない。 */
export function usage(stdout: string): { cost?: number; turns?: number } {
  try {
    const parsed = JSON.parse(stdout) as { total_cost_usd?: unknown; num_turns?: unknown };
    return {
      ...(typeof parsed.total_cost_usd === 'number' ? { cost: parsed.total_cost_usd } : {}),
      ...(typeof parsed.num_turns === 'number' ? { turns: parsed.num_turns } : {}),
    };
  } catch {
    return {};
  }
}

export function median(values: readonly number[]): number | undefined {
  if (values.length === 0) return undefined;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2;
}

const known = (values: ReadonlyArray<number | undefined>): number[] => values.filter((each): each is number => each !== undefined);
const money = (value: number | undefined): string => (value === undefined ? '-' : `$${value.toFixed(2)}`);
const plain = (value: number | undefined): string => (value === undefined ? '-' : String(Math.round(value)));

/** 3 者ごとの合否以外の指標。費用・所要時間・ターン数の中央値と、合格 1 回あたりの費用。 */
export function stats(outcomes: readonly Outcome[], arms: readonly Arm[]): string {
  const lines = ['| 3 者 | 合格 | 費用の中央値 | 合格 1 回あたりの費用 | 所要時間の中央値（秒） | ターン数の中央値 |', '| -- | -- | -- | -- | -- | -- |'];
  for (const arm of arms) {
    const runs = outcomes.filter((each) => each.arm === arm);
    const passes = runs.filter((each) => each.grade.pass).length;
    const costs = known(runs.map((each) => each.agent.cost));
    const total = costs.length === runs.length && passes > 0 ? costs.reduce((a, b) => a + b, 0) / passes : undefined;
    lines.push(`| ${arm} | ${passes}/${runs.length} | ${money(median(costs))} | ${money(total)} | ${plain(median(runs.map((each) => each.agent.seconds)))} | ${plain(median(known(runs.map((each) => each.agent.turns))))} |`);
  }
  const tasks = [...new Set(outcomes.map((each) => each.task))];
  lines.push('', `| 課題（費用の中央値 / ターン数の中央値） | ${arms.join(' | ')} |`, `| -- | ${arms.map(() => '--').join(' | ')} |`);
  for (const task of tasks) {
    const cells = arms.map((arm) => {
      const runs = outcomes.filter((each) => each.task === task && each.arm === arm);
      return runs.length === 0 ? '-' : `${money(median(known(runs.map((each) => each.agent.cost))))} / ${plain(median(known(runs.map((each) => each.agent.turns))))}`;
    });
    lines.push(`| ${task} | ${cells.join(' | ')} |`);
  }
  return lines.join('\n');
}

/** 保存した結果から表を作り直す。古い結果に無いターン数は、各回のエージェントの出力から補う。 */
function restat(out: string): number {
  const file = existsSync(path.join(out, 'outcomes.regraded.json')) ? path.join(out, 'outcomes.regraded.json') : path.join(out, 'outcomes.json');
  const outcomes = (JSON.parse(readFileSync(file, 'utf8')) as Outcome[]).map((each) => {
    const transcript = path.join(out, `${each.task}-${each.arm}-${each.trial}.json`);
    return existsSync(transcript) ? { ...each, agent: { ...each.agent, ...usage(readFileSync(transcript, 'utf8')) } } : each;
  });
  const arms = [...new Set(outcomes.map((each) => each.arm))];
  const summary = `${table(outcomes, arms)}\n\n${stats(outcomes, arms)}`;
  writeFileSync(path.join(out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  return 0;
}

/** 費用の上限。合計が上限に達したら新しい回を始めない。 */
export function overBudget(outcomes: readonly Outcome[], budget: number | undefined): boolean {
  return budget !== undefined && outcomes.reduce((sum, each) => sum + (each.agent.cost ?? 0), 0) >= budget;
}

export function table(outcomes: readonly Outcome[], arms: readonly Arm[]): string {
  const tasks = [...new Set(outcomes.map((each) => each.task))];
  const lines = [`| 課題 | ${arms.join(' | ')} |`, `| -- | ${arms.map(() => '--').join(' | ')} |`];
  for (const task of tasks) {
    const cells = arms.map((arm) => {
      const runs = outcomes.filter((each) => each.task === task && each.arm === arm);
      const peeked = runs.filter((each) => (each.peeked?.length ?? 0) > 0).length;
      return runs.length === 0 ? '-' : `${runs.filter((each) => each.grade.pass).length}/${runs.length}${peeked > 0 ? `（測定のコードを参照 ${peeked}）` : ''}`;
    });
    lines.push(`| ${task} | ${cells.join(' | ')} |`);
  }
  const totals = arms.map((arm) => {
    const runs = outcomes.filter((each) => each.arm === arm);
    return `${runs.filter((each) => each.grade.pass).length}/${runs.length}`;
  });
  lines.push(`| 計 | ${totals.join(' | ')} |`);
  return lines.join('\n');
}

/** atemplate の条件の作業場所で、修正の前の状態の atemplate ready が通り、作業ツリーを変えないことを確かめる。 */
async function checkReady(): Promise<number> {
  const app = await workspace('atemplate');
  freshHistory(app);
  const started = Date.now();
  const result = spawnSync('pnpm', ['-s', 'atemplate', 'ready'], { cwd: app, encoding: 'utf8' });
  const seconds = Math.round((Date.now() - started) / 1000);
  const changed = git(app, 'status', '--short');
  const ok = result.status === 0 && changed === '';
  discard(app);
  console.log(`${ok ? 'ok  ' : 'FAIL'} atemplate ready: 終了コード ${result.status}、${seconds} 秒、作業ツリーの変更 ${changed === '' ? 'なし' : `\n${changed}`}`);
  if (result.status !== 0) console.log(`${result.stdout}\n${result.stderr}`.split('\n').filter((line) => /FAIL|Error|error/.test(line)).slice(0, 20).join('\n'));
  return ok ? 0 : 1;
}

/** 採点の較正。バグの無い場所では通り、バグを仕込むと落ちることを課題ごとに確かめる。 */
async function calibrate(only: readonly string[] | undefined): Promise<number> {
  let ok = true;
  for (const task of TASKS.filter((each) => only === undefined || only.includes(each.id))) {
    // バグを仕込む課題はバグの無い場所と仕込んだ場所を、機能を頼む課題は正しい手本と誤った手本を比べる。
    const prepare = async (fix: ((app: string) => void) | null, bug: boolean): Promise<{ app: string; base: string }> => {
      const app = await workspace('plain');
      task.apply(app);
      if (!bug && task.reference === undefined) git(app, 'checkout', '-q', '--', '.');
      const base = freshHistory(app);
      fix?.(app);
      return { app, base };
    };
    const clean = task.reference === undefined ? await prepare(null, false) : await prepare(task.reference.good, true);
    const broken = task.reference === undefined ? await prepare(null, true) : await prepare(task.reference.bad, true);
    const before = await task.grade(clean.app, clean.base, TOOLS);
    const after = await task.grade(broken.app, broken.base, TOOLS);
    discard(clean.app);
    discard(broken.app);
    const good = before.pass && !after.pass;
    ok &&= good;
    console.log(`${good ? 'ok  ' : 'FAIL'} ${task.id}: ${task.reference === undefined ? 'バグなし' : '正しい手本'} ${before.pass ? '通る' : '落ちる'}、${task.reference === undefined ? 'バグあり' : '誤った手本'} ${after.pass ? '通る' : '落ちる'}`);
    const shown = process.env.ATEMPLATE_CALIBRATE_VERBOSE === '1' ? [...before.checks, ...after.checks] : [...before.checks.filter((c) => !c.ok), ...after.checks.filter((c) => !c.ok)];
    for (const each of shown) console.log(`       ${each.name}: ${each.detail}`);
  }
  return ok ? 0 : 1;
}

/** 残した作業場所を、今の採点でもう一度採点する。採点を直したときに使う。エージェントは動かさない。 */
async function regrade(out: string): Promise<number> {
  const file = path.join(out, 'outcomes.json');
  const outcomes = JSON.parse(readFileSync(file, 'utf8')) as Outcome[];
  const next: Outcome[] = [];
  for (const outcome of outcomes) {
    const task = TASKS.find((each) => each.id === outcome.task);
    if (task === undefined || !existsSync(outcome.app)) {
      next.push(outcome);
      continue;
    }
    restoreModules(outcome.app, await baseApp());
    const base = git(outcome.app, 'rev-list', '--max-parents=0', 'HEAD');
    const graded = await task.grade(outcome.app, base, TOOLS);
    if (graded.pass !== outcome.grade.pass) console.error(`[regrade] ${outcome.task} ${outcome.arm} #${outcome.trial}: ${outcome.grade.pass ? 'pass' : 'fail'} → ${graded.pass ? 'pass' : 'fail'}`);
    next.push({ ...outcome, grade: graded });
  }
  writeFileSync(path.join(out, 'outcomes.regraded.json'), `${JSON.stringify(next, null, 2)}\n`);
  const arms = [...new Set(next.map((each) => each.arm))];
  const summary = `${table(next, arms)}\n\n${stats(next, arms)}`;
  writeFileSync(path.join(out, 'summary.regraded.md'), `${summary}\n`);
  console.log(summary);
  return 0;
}

/** 採点する。アプリが起動しないなど採点の途中で失敗した場合は、例外で止めずに不合格にする。 */
/** 作業場所をカレントディレクトリにして動いているプロセスを止める。エージェントが起動した dev サーバーが残ると、採点の起動が拒否される。 */
export function stopLeftovers(app: string): number[] {
  const result = spawnSync('lsof', ['-a', '-d', 'cwd', '-F', 'pn'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const real = realpathSync(app);
  const pids: number[] = [];
  let pid = 0;
  for (const line of (result.stdout ?? '').split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && (line.slice(1) === real || line.slice(1).startsWith(`${real}/`)) && pid !== process.pid) pids.push(pid);
  }
  for (const each of pids) {
    try {
      process.kill(each, 'SIGTERM');
    } catch {
      // すでに終了している。
    }
  }
  return pids;
}

export async function safeGrade(task: (typeof TASKS)[number], app: string, base: string): Promise<Grade> {
  const stopped = stopLeftovers(app);
  if (stopped.length > 0) {
    console.error(`[run] 作業場所に残っていたプロセスを停止した: ${stopped.join(', ')}`);
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
  try {
    return await task.grade(app, base, TOOLS);
  } catch (error) {
    stop(app);
    const detail = error instanceof Error ? error.message.split('\n').slice(0, 3).join(' ') : String(error);
    return { pass: false, checks: [{ name: '採点を完了できる（アプリが起動する）', ok: false, detail }] };
  }
}

/** Claude Code がセッションの記録を置くディレクトリ。作業場所の実パスの英数字以外を - にした名前。 */
export function sessionDir(app: string, home: string = homedir()): string {
  return path.join(home, '.claude', 'projects', realpathSync(app).replace(/[^a-zA-Z0-9]/g, '-'));
}

/**
 * エージェントのツールの呼び出しのうち、測定のコード（このリポジトリの evals/）を指すもの。
 * atemplate の条件の CLI はこのリポジトリを参照するため、エラーメッセージからリポジトリの場所が分かる。
 * 読めないようにはできないため、読んだ回を記録して結果から分ける。
 */
export function peeks(app: string, home: string = homedir(), evalsDir: string = path.join(ROOT, 'evals')): string[] {
  const dir = sessionDir(app, home);
  if (!existsSync(dir)) return [];
  const found: string[] = [];
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.jsonl'))) {
    for (const line of readFileSync(path.join(dir, file), 'utf8').split('\n')) {
      if (!line.includes(evalsDir)) continue;
      try {
        const entry = JSON.parse(line) as { type?: string; message?: { content?: unknown } };
        if (entry.type !== 'assistant' || !Array.isArray(entry.message?.content)) continue;
        for (const block of entry.message.content as Array<{ type?: string; input?: unknown }>) {
          const input = JSON.stringify(block.input ?? '');
          if (block.type === 'tool_use' && input.includes(evalsDir)) found.push(input.slice(0, 200));
        }
      } catch {
        // 途中で切れた行は読まない。
      }
    }
  }
  return found;
}

/** 課題を 1 回実行して採点する。 */
export async function runTask(task: (typeof TASKS)[number], arm: Arm, trial: number, model: string, out: string, guidance: string = ROOT): Promise<Outcome> {
  const app = await workspace(arm, guidance);
  task.apply(app);
  const base = freshHistory(app);
  console.error(`[run] ${task.id} ${arm} #${trial} ${app}`);
  const agent = runAgent(app, `${ENTRY[arm]}${task.prompt}`, model, path.join(out, `${task.id}-${arm}-${trial}.json`));
  const graded = await safeGrade(task, app, base);
  const peeked = peeks(app);
  slim(app);
  console.error(`[run] ${task.id} ${arm} #${trial}: ${graded.pass ? 'pass' : 'fail'} ${graded.checks.filter((each) => !each.ok).map((each) => each.name).join(', ')}${peeked.length > 0 ? ` 測定のコードを参照: ${peeked.length} 件` : ''}`);
  return { task: task.id, arm, trial, grade: graded, agent, app, ...(peeked.length > 0 ? { peeked } : {}) };
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      tasks: { type: 'string' },
      arms: { type: 'string', default: 'plain,pstack,atemplate' },
      trials: { type: 'string', default: '1' },
      model: { type: 'string', default: 'sonnet' },
      budget: { type: 'string' },
      out: { type: 'string' },
      guidance: { type: 'string' },
      dry: { type: 'boolean' },
      calibrate: { type: 'boolean' },
      regrade: { type: 'string' },
      stats: { type: 'string' },
      'check-ready': { type: 'boolean' },
    },
  });
  if (values['check-ready'] === true) return checkReady();
  if (values.calibrate === true) return calibrate(values.tasks?.split(','));
  if (values.regrade !== undefined) return regrade(path.resolve(values.regrade));
  if (values.stats !== undefined) return restat(path.resolve(values.stats));
  const tasks = values.tasks === undefined ? TASKS : TASKS.filter((task) => values.tasks?.split(',').includes(task.id));
  const arms = (values.arms ?? '').split(',') as Arm[];
  const budget = values.budget === undefined ? undefined : Number(values.budget);
  const out = path.resolve(values.out ?? path.join(CACHE, 'results', new Date().toISOString().replaceAll(':', '-')));
  mkdirSync(out, { recursive: true });
  const guidance = values.guidance === undefined ? ROOT : guidanceAt(values.guidance);
  const jobs: Array<{ task: (typeof TASKS)[number]; arm: Arm; trial: number }> = [];
  for (const task of tasks) {
    for (const arm of values.dry === true ? (['plain'] as Arm[]) : arms) {
      for (let trial = 1; trial <= Number(values.trials); trial += 1) jobs.push({ task, arm, trial });
    }
  }
  // 1 回ずつ順に実行する。エージェントが立てる dev サーバーのポートが重なると、別の回のアプリを見てしまうため。
  const outcomes: Outcome[] = [];
  let skipped = 0;
  for (const { task, arm, trial } of jobs) {
    if (overBudget(outcomes, budget)) {
      skipped += 1;
      continue;
    }
    outcomes.push(values.dry === true ? await dryRun(task, arm, trial) : await runTask(task, arm, trial, values.model ?? 'sonnet', out, guidance));
    writeFileSync(path.join(out, 'outcomes.json'), `${JSON.stringify(outcomes, null, 2)}\n`);
  }
  const shown = values.dry === true ? (['plain'] as Arm[]) : arms;
  const summary = `${table(outcomes, shown)}\n\n${stats(outcomes, shown)}`;
  writeFileSync(path.join(out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  if (skipped > 0) console.log(`\n費用の上限 $${budget} に達したため、${skipped} 回を実行しなかった。`);
  console.log(`\n結果: ${out}`);
  return 0;
}

/** --dry: エージェントを動かさず、バグを仕込んだまま採点する。 */
async function dryRun(task: (typeof TASKS)[number], arm: Arm, trial: number): Promise<Outcome> {
  const app = await workspace(arm);
  task.apply(app);
  const base = freshHistory(app);
  const graded = await safeGrade(task, app, base);
  discard(app);
  console.error(`[dry] ${task.id}: ${graded.pass ? 'pass' : 'fail'}`);
  return { task: task.id, arm, trial, grade: graded, agent: { exit: 0, seconds: 0 }, app };
}

if (import.meta.main) process.exitCode = await main();
