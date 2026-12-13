import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { bindingsIn, discard, gradingPort, guidanceAt, median, peeks, removeDoctor, rebind, removePlaybooks, restoreModules, sessionDir, settleBase, slim, overBudget, safeGrade, stats, stopLeftovers, usage, type Outcome } from '../src/run.ts';
import type { TASKS } from '../src/tasks.ts';

/** テストで作った一時ディレクトリ。テストが失敗しても、ファイルの終わりに消す。 */
const made: string[] = [];
function temporary(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

test('採点の途中で例外が出たら止めずに不合格にする', async () => {
  const task = {
    id: 'x',
    prompt: '',
    apply: () => {},
    grade: () => {
      throw new Error('http://127.0.0.1:3600/ が使える状態にならなかった');
    },
  } as unknown as (typeof TASKS)[number];
  const graded = await safeGrade(task, temporary('app-'), 'HEAD');
  assert.equal(graded.pass, false);
  assert.match(graded.checks[0]?.detail ?? '', /使える状態にならなかった/);
});

test('作業場所で動いたままのプロセスを止める', async () => {
  const app = temporary('app-');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { cwd: app, stdio: 'ignore' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const exited = new Promise((resolve) => child.on('exit', resolve));
  assert.ok(stopLeftovers(app).includes(child.pid as number));
  await exited;
  assert.deepEqual(stopLeftovers(app), []);
});

test('採点の済んだ作業場所から node_modules と .next を消し、regrade の前に土台から戻す', () => {
  const root = temporary('slim-');
  const app = path.join(root, 'app');
  const base = path.join(root, 'base');
  for (const dir of [app, base]) {
    mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), dir === base ? 'base' : 'app');
  }
  mkdirSync(path.join(app, '.next'));
  writeFileSync(path.join(app, 'page.tsx'), 'kept');
  slim(app);
  assert.equal(existsSync(path.join(app, 'node_modules')), false);
  assert.equal(existsSync(path.join(app, '.next')), false);
  assert.equal(readFileSync(path.join(app, 'page.tsx'), 'utf8'), 'kept');
  restoreModules(app, base);
  assert.equal(readFileSync(path.join(app, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'base');
  // node_modules が残っている作業場所は上書きしない。
  writeFileSync(path.join(app, 'node_modules', 'pkg', 'index.js'), 'own');
  restoreModules(app, base);
  assert.equal(readFileSync(path.join(app, 'node_modules', 'pkg', 'index.js'), 'utf8'), 'own');
});

test('使わない作業場所は、workspace が作った一時ディレクトリごと消す', () => {
  const root = temporary('dev-');
  const app = path.join(root, 'todo-app');
  mkdirSync(app);
  discard(app);
  assert.equal(existsSync(root), false);
});

test('採点のポートは Next.js が予約済みとするポートを避ける', () => {
  const reserved = new Set([3659, 4045, 5060, 5061, 6000]);
  for (let index = 0; index < 1000; index += 1) {
    const port = gradingPort(undefined);
    assert.ok(port >= 4200 && port < 4500, String(port));
    assert.ok(!reserved.has(port) && !reserved.has(port + 1000), String(port));
    const moved = gradingPort('4500');
    assert.ok(moved >= 4500 && moved < 4800, String(moved));
    assert.ok(!reserved.has(moved) && !reserved.has(moved + 1000), String(moved));
  }
});

test('採点のポートの範囲は決めた始まりだけを受け付ける', () => {
  for (const base of ['5000', '3500', 'abc', '']) assert.throws(() => gradingPort(base), /ATEMPLATE_EVAL_PORT_BASE/);
});

test('git の ref のスキルとルールを取り出す', () => {
  const dir = guidanceAt('HEAD');
  assert.match(readFileSync(path.join(dir, 'skills', 'atemplate-mode', 'SKILL.md'), 'utf8'), /^name: atemplate-mode$/m);
  assert.ok(existsSync(path.join(dir, 'template', 'atemplate', 'rules', 'always.md')));
  assert.ok(!existsSync(path.join(dir, 'packages')));
  assert.throws(() => guidanceAt('no-such-ref'));
});

/** 検査用に binding の形の値を作る。署名は 43 文字の base64url（中身は検査しない）。 */
function fakeBinding(claims: Record<string, unknown>, signature = 'A'.repeat(43)): string {
  return `${Buffer.from(JSON.stringify(claims)).toString('base64url')}.${signature}`;
}

test('画面の応答から、指定した表と項目の binding だけを取り出す', () => {
  const title = fakeBinding({ t: 'binding', table: 'todos', field: 'title', user: 'carol' });
  const completed = fakeBinding({ t: 'binding', table: 'todos', field: 'completed' });
  const subscription = fakeBinding({ t: 'subscription', table: 'todos', field: 'title' });
  // RSC のテキスト行は区切り文字無しで次の行が続く。署名の後ろの f2 を含めない。
  const flight = `f1:T4df,${title}f2:T4ea,${completed}\n3:"${subscription}"\n4:"${title}"`;
  assert.deepEqual(bindingsIn(flight, 'todos', 'title'), [title]);
  assert.deepEqual(bindingsIn(flight, 'todos', 'completed'), [completed]);
});

test('binding でない値や署名の短い値は binding として扱わない', () => {
  const short = fakeBinding({ t: 'binding', table: 'todos', field: 'title' }, 'A'.repeat(20));
  const broken = `eyJub3QganNvbg.${'A'.repeat(43)}`;
  assert.deepEqual(bindingsIn(`${short} ${broken} eyJ`, 'todos', 'title'), []);
});

test('記録した書き込みの binding と値を差し替え、操作の id を新しくする', () => {
  const body = JSON.stringify([{ binding: 'bob', operationId: 'a'.repeat(32), updaterId: 'u_1', value: 'old' }]);
  const next = JSON.parse(rebind(body, 'carol', 'new') ?? 'null') as Array<Record<string, unknown>>;
  assert.equal(next[0]?.binding, 'carol');
  assert.equal(next[0]?.value, 'new');
  assert.equal(next[0]?.updaterId, 'u_1');
  assert.notEqual(next[0]?.operationId, 'a'.repeat(32));
});

test('想定と違う形の書き込みは差し替えない', () => {
  assert.equal(rebind('not json', 'carol', 'new'), undefined);
  assert.equal(rebind(JSON.stringify([{ subscription: 'x' }]), 'carol', 'new'), undefined);
  assert.equal(rebind(JSON.stringify([{ binding: 'a' }, { binding: 'b' }]), 'carol', 'new'), undefined);
});

test('エージェントの出力から費用とターン数を読み、読めない出力では値を含めない', () => {
  assert.deepEqual(usage(JSON.stringify({ total_cost_usd: 0.42, num_turns: 17 })), { cost: 0.42, turns: 17 });
  assert.deepEqual(usage(''), {});
  assert.deepEqual(usage('{"total_cost_usd":"0.4"}'), {});
});

test('中央値は偶数個なら中央の 2 つの平均、空なら値なし', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([]), undefined);
});

const outcome = (arm: Outcome['arm'], pass: boolean, cost: number | undefined, turns?: number): Outcome =>
  ({ task: 't', arm, trial: 1, grade: { pass, checks: [] }, agent: { exit: 0, seconds: 10, ...(cost === undefined ? {} : { cost }), ...(turns === undefined ? {} : { turns }) }, app: '' }) as unknown as Outcome;

test('3 者ごとに費用の中央値と合格 1 回あたりの費用を出す', () => {
  const table = stats([outcome('pstack', true, 1, 30), outcome('pstack', false, 3, 50), outcome('atemplate', true, 0.2, 8), outcome('atemplate', true, 0.4, 12)], ['pstack', 'atemplate']);
  assert.match(table, /\| pstack \| 1\/2 \| \$2\.00 \| \$4\.00 \| 10 \| 40 \|/);
  assert.match(table, /\| atemplate \| 2\/2 \| \$0\.30 \| \$0\.30 \| 10 \| 10 \|/);
});

test('費用の分からない回や合格の無い 3 者には、合格 1 回あたりの費用を出さない', () => {
  const table = stats([outcome('plain', true, undefined), outcome('pstack', false, 1)], ['plain', 'pstack']);
  assert.match(table, /\| plain \| 1\/1 \| - \| - \|/);
  assert.match(table, /\| pstack \| 0\/1 \| \$1\.00 \| - \|/);
});

test('費用の合計が上限に達したら新しい回を始めない', () => {
  const runs = [outcome('plain', true, 2), outcome('plain', true, 3)];
  assert.equal(overBudget(runs, undefined), false);
  assert.equal(overBudget(runs, 5.01), false);
  assert.equal(overBudget(runs, 5), true);
});

test('エージェントが測定のコードを参照したツールの呼び出しを見つける', () => {
  const home = temporary('home-');
  const app = temporary('app-');
  const evalsDir = '/repo/evals';
  mkdirSync(sessionDir(app, home), { recursive: true });
  const call = (input: unknown) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input }] } });
  const lines = [
    call({ command: 'cat src/permissions.ts' }),
    JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'see /repo/evals/src/tasks.ts' }] } }),
    call({ file_path: '/repo/evals/src/tasks.ts' }),
    '{"type":"assistant", /repo/evals 途中で切れた行',
  ];
  writeFileSync(path.join(sessionDir(app, home), 's.jsonl'), lines.join('\n'));
  const found = peeks(app, home, evalsDir);
  assert.equal(found.length, 1);
  assert.match(found[0] ?? '', /tasks\.ts/);
  assert.deepEqual(peeks(temporary('app-'), home, evalsDir), []);
});

test('土台に pnpm check・pnpm build・形式検証の期待の表を置き、検証で変わるファイルを追跡しない', () => {
  const dir = temporary('base-');
  mkdirSync(path.join(dir, 'src'));
  mkdirSync(path.join(dir, '.atemplate'));
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules/\n');
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'reactive dev' } }));
  settleBase(dir);
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(manifest.scripts['check'], 'tsc --noEmit');
  assert.match(manifest.scripts['build'] ?? '', /NEXT_ADAPTER_PATH=.*next build/);
  assert.match(readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^next-env\.d\.ts$/m);
  assert.match(readFileSync(path.join(dir, '.gitignore'), 'utf8'), /^\.atemplate\/passed\/$/m);
  assert.ok(readFileSync(path.join(dir, '.atemplate', 'formal.expect.json'), 'utf8').length > 0);
});

const REPO_SKILLS = path.resolve(import.meta.dirname, '..', '..', 'skills');

test('プレイブックを外すと、playbooks/ と atemplate-mode の節と原則の言及が消え、ほかの節は残る', () => {
  const skills = temporary('skills-');
  cpSync(REPO_SKILLS, skills, { recursive: true });
  removePlaybooks(skills);
  const mode = readFileSync(path.join(skills, 'atemplate-mode', 'SKILL.md'), 'utf8');
  assert.equal(existsSync(path.join(skills, 'atemplate-mode', 'playbooks')), false);
  assert.doesNotMatch(mode, /playbooks\//);
  assert.doesNotMatch(mode, /^## プレイブック$/m);
  assert.match(mode, /^## 原則$/m);
  assert.match(mode, /^## 完了の前に通す検証$/m);
  for (const name of readdirSync(skills).filter((each) => each.startsWith('principle-'))) {
    assert.doesNotMatch(readFileSync(path.join(skills, name, 'SKILL.md'), 'utf8'), /\*\* のプレイブック|のプレイブックで/, name);
  }
});

test('doctor を外すと、doctor は使えないと返し、ほかのサブコマンドは CLI に渡す', () => {
  const app = temporary('app-');
  mkdirSync(path.join(app, '.atemplate'));
  mkdirSync(path.join(app, '.claude', 'skills', 'atemplate-doctor'), { recursive: true });
  writeFileSync(path.join(app, 'package.json'), JSON.stringify({ scripts: {} }));
  const cli = path.join(app, 'fake-cli.mjs');
  writeFileSync(cli, 'console.log("cli", process.argv.slice(2).join(" "));\n');
  removeDoctor(app, cli);
  assert.equal(existsSync(path.join(app, '.claude', 'skills', 'atemplate-doctor')), false);
  const manifest = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  assert.equal(manifest.scripts['atemplate'], 'node .atemplate/cli.mjs');
  const run = (...args: string[]) => spawnSync(process.execPath, ['.atemplate/cli.mjs', ...args], { cwd: app, encoding: 'utf8' });
  assert.match(run('doctor').stdout, /使えません/);
  assert.doesNotMatch(run('doctor').stdout, /^cli/m);
  assert.equal(run('verify', 'two-users').stdout.trim(), 'cli verify two-users');
});
