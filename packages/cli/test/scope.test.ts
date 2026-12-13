import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { COMMANDS, planAll } from '../src/commands.ts';
import { planReady, recordPassed, workingTree } from '../src/gate.ts';
import { decideScope, skeleton, textOnlyDiff } from '../src/scope.ts';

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

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@localhost', ...args], { cwd, encoding: 'utf8' }).trim();
}

const PAGE = ['export default function Home() {', '  return (', '    <main className="p-4">', '      <h1 className="text-2xl">atemplate app</h1>', '      <p>説明の文</p>', '    </main>', '  );', '}', ''].join('\n');

const TITLE = { role: 'textbox', name: 't1 のタイトル' };
const VERIFY = {
  users: { alice: { button: 'Alice としてサインイン' }, bob: { button: 'Bob としてサインイン' } },
  twoUsers: [{ id: 'x', path: '/', writers: ['alice', 'bob'], readers: [], denied: [], write: { ...TITLE, action: 'fill', value: '{value}' } }],
  matrix: [{ id: 'm', path: '/', read: TITLE, write: { ...TITLE, action: 'fill', value: '{value}' }, expect: { alice: 'write', bob: 'write' } }],
};

function write(dir: string, file: string, content: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), content);
}

/** 全段が通った記録を持つアプリ。 */
function app(options: { record?: 'full' | 'light' | 'none' } = {}): string {
  const dir = temporary('atemplate-scope-');
  git(dir, 'init', '-q');
  write(dir, '.gitignore', '/.atemplate/passed/\n');
  write(dir, '.atemplate/verify.json', `${JSON.stringify(VERIFY, null, 2)}\n`);
  write(dir, 'src/app/page.tsx', PAGE);
  write(dir, 'src/app/globals.css', 'main { color: black; }\n');
  write(dir, 'src/shared/ui/sign-in.tsx', 'export default function SignIn() {\n  return <button type="button">Alice としてサインイン</button>;\n}\n');
  write(dir, 'src/domain/authz.ts', 'export const canEdit = (role: string): boolean => role === "owner";\n');
  write(dir, 'src/domain/authz.test.ts', 'test("a", () => {});\n');
  write(dir, 'README.md', '# app\n');
  write(dir, '.reactive/authority.mts', 'export const buildId = "b_1bc193d48b86ef5cc22d";\nexport const programs = [a];\n');
  write(dir, '.reactive/features/list.authority.mts', ['    $.h("h2", { className: "text-lg" }, "メンバー"),', '    $.h("p", null, check("owner")),', ''].join('\n'));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  const record = options.record ?? 'full';
  if (record === 'full') recordPassed(dir, workingTree(dir), ['pnpm check']);
  if (record === 'light') recordPassed(dir, workingTree(dir), ['pnpm check'], { mode: 'light', skipped: [{ step: 'atemplate verify formal', reason: 'x' }] });
  return dir;
}

function edit(dir: string, file: string, from: string, to: string): void {
  const full = path.join(dir, file);
  const before = readFileSync(full, 'utf8');
  assert.ok(before.includes(from), `${file} に ${from} が無い`);
  writeFileSync(full, before.replace(from, to));
}

const decide = (dir: string) => decideScope(dir, workingTree(dir));

test('全段が通った記録からタグの間の文言だけを変えたら軽い ready にする', () => {
  const dir = app();
  edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>説明の文を直した</p>');
  edit(dir, 'src/app/page.tsx', 'atemplate app</h1>', 'atemplate のアプリ</h1>');
  const scope = decide(dir);
  assert.equal(scope.mode, 'light', scope.reason);
  assert.deepEqual(scope.changed, ['src/app/page.tsx']);
});

test('文言の変更で生成物のビルド ID と要素の文言だけが変わったら軽い ready にする', () => {
  const dir = app();
  edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>直した</p>');
  edit(dir, '.reactive/authority.mts', 'b_1bc193d48b86ef5cc22d', 'b_663c54417f77dfa96ebe');
  edit(dir, '.reactive/features/list.authority.mts', '"メンバー"),', '"メンバーの一覧"),');
  git(dir, 'commit', '-qam', '文言');
  assert.equal(decide(dir).mode, 'light', decide(dir).reason);
});

test('src/ の外の Markdown とテストだけの変更は軽い ready にする（コミット済みでも）', () => {
  const dir = app();
  write(dir, 'README.md', '# app\n\n説明\n');
  write(dir, 'docs/notes.md', 'メモ\n');
  write(dir, 'src/domain/authz.test.ts', 'test("a", () => {});\ntest("b", () => {});\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'docs');
  assert.equal(decide(dir).mode, 'light');
});

test('変更が無ければ軽い ready にする', () => {
  assert.equal(decide(app()).mode, 'light');
});

const FULL_CASES: ReadonlyArray<{ readonly name: string; readonly change: (dir: string) => void; readonly reason: RegExp }> = [
  { name: '権限の関数', change: (dir) => edit(dir, 'src/domain/authz.ts', '"owner"', '"member"'), reason: /authz\.ts/ },
  { name: '属性（className）', change: (dir) => edit(dir, 'src/app/page.tsx', 'className="p-4"', 'className="hidden"'), reason: /タグの間の文言以外/ },
  { name: '行の追加', change: (dir) => edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>説明の文</p>\n      <p>追加</p>'), reason: /行の追加か削除/ },
  { name: '式を含む文言', change: (dir) => edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>{secret}</p>'), reason: /タグの間の文言以外/ },
  { name: '画面の検証が使う名前', change: (dir) => edit(dir, 'src/shared/ui/sign-in.tsx', 'Alice としてサインイン', 'Alice でサインイン'), reason: /タグの間の文言以外|Alice としてサインイン/ },
  { name: '生成物のビルド ID と文言以外', change: (dir) => edit(dir, '.reactive/authority.mts', '[a]', '[a, b]'), reason: /文言以外/ },
  { name: '生成物の要素の属性', change: (dir) => edit(dir, '.reactive/features/list.authority.mts', '"text-lg"', '"hidden"'), reason: /文言以外/ },
  { name: '生成物の式の中の文字列', change: (dir) => edit(dir, '.reactive/features/list.authority.mts', 'check("owner")', 'check("member")'), reason: /文言以外/ },
  { name: 'CSS', change: (dir) => edit(dir, 'src/app/globals.css', 'black', 'red'), reason: /globals\.css/ },
  { name: 'ファイルの追加', change: (dir) => write(dir, 'src/app/new/page.tsx', 'export default function P() {\n  return <p>x</p>;\n}\n'), reason: /追加・削除/ },
  { name: 'ファイルの削除', change: (dir) => rmSync(path.join(dir, 'src/app/page.tsx')), reason: /追加・削除/ },
  { name: '検証の設定', change: (dir) => write(dir, '.atemplate/verify.json', '{}\n'), reason: /verify\.json/ },
  { name: '設定ファイル', change: (dir) => write(dir, 'next.config.ts', 'export default {};\n'), reason: /next\.config\.ts/ },
  { name: 'atemplate/ の Markdown', change: (dir) => write(dir, 'atemplate/rules/app.md', 'x\n'), reason: /atemplate\/rules/ },
];

for (const each of FULL_CASES) {
  test(`省いてよいと判定できない変更はすべて実行する: ${each.name}`, () => {
    const dir = app();
    each.change(dir);
    const scope = decide(dir);
    assert.equal(scope.mode, 'full');
    assert.match(scope.reason, each.reason);
  });
}

test('文言だけでも画面の検証が使う名前を含む行ならすべて実行する', () => {
  const dir = app();
  edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>t1 のタイトル</p>');
  const scope = decide(dir);
  assert.equal(scope.mode, 'full');
  assert.match(scope.reason, /t1 のタイトル/);
});

test('全段が通った記録が無ければすべて実行する', () => {
  const dir = app({ record: 'none' });
  edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>直した</p>');
  assert.match(decide(dir).reason, /記録が無い/);
});

test('軽い ready の記録は基準にしない', () => {
  const dir = app({ record: 'light' });
  edit(dir, 'src/app/page.tsx', '<p>説明の文</p>', '<p>直した</p>');
  const scope = decide(dir);
  assert.equal(scope.mode, 'full');
  assert.match(scope.reason, /記録が無い/);
});

test('基準の tree が git に無い記録は使わずにすべて実行する', () => {
  const dir = app({ record: 'none' });
  recordPassed(dir, '1'.repeat(40), ['pnpm check']);
  assert.equal(decide(dir).mode, 'full');
});

test('verify.json を読めなければすべて実行する', () => {
  const dir = app();
  write(dir, '.atemplate/verify.json', '{');
  assert.equal(decide(dir).mode, 'full');
});

test('比較演算子を含む行は文言として扱わない', () => {
  assert.notEqual(skeleton('      {count > 1 && limit < 3}'), skeleton('      {count > 2 && limit < 3}'));
  assert.notEqual(skeleton('    <p>{a>1, b<c}</p>'), skeleton('    <p>{a>2, b<c}</p>'));
  assert.equal(skeleton('    <p className="x">文言</p>'), skeleton('    <p className="x">別の文言</p>'));
  const diff = ['@@ -1 +1 @@', '-  if (a > 1 && b < 2) return;', '+  if (a > 2 && b < 2) return;'].join('\n');
  assert.match(textOnlyDiff(diff, []) ?? '', /タグの間の文言以外/);
});

test('軽い ready は形式検証とブラウザの検証を省き、理由を残す', () => {
  const light = planReady({ mode: 'light', base: 'a'.repeat(40), changed: ['src/app/page.tsx'], reason: '文言だけ' }, '5210');
  assert.deepEqual(
    light.steps.map((step) => [step.name, step.args.join(' ')]),
    [
      ['pnpm check', 'check'],
      ['pnpm build', 'build'],
      ['atemplate verify（two-users,matrix,limits を除く）', '-s atemplate verify --skip two-users,matrix,limits --port 5210'],
    ],
  );
  assert.deepEqual(
    light.skipped.map((each) => each.step),
    ['atemplate verify two-users', 'atemplate verify matrix', 'atemplate verify limits', 'atemplate verify formal'],
  );
  assert.ok(light.skipped.every((each) => each.reason === '文言だけ'));
  const full = planReady({ mode: 'full', base: null, changed: [], reason: 'x' });
  assert.deepEqual(full.steps.map((step) => step.name), ['pnpm check', 'pnpm build', 'atemplate verify', 'atemplate verify formal']);
  assert.deepEqual(full.skipped, []);
});

test('atemplate verify --skip は全検証から除き、知らない名前は失敗にする', async () => {
  const dir = app();
  assert.deepEqual(planAll(dir, { skip: 'two-users,matrix' }), ['refusals', 'bundle']);
  assert.deepEqual(planAll(dir, {}), ['refusals', 'bundle', 'two-users', 'matrix']);
  assert.equal(await COMMANDS.verify?.run({ app: dir, skip: 'two-user' }, []), 2);
});
