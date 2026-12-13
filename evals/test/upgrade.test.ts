import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { CUSTOM, grade } from '../src/upgrade.ts';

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

function app(dir: string, workflow: string, ref: string): string {
  mkdirSync(path.join(dir, 'atemplate'), { recursive: true });
  mkdirSync(path.join(dir, '.github', 'workflows'), { recursive: true });
  mkdirSync(path.join(dir, 'src', 'shared'), { recursive: true });
  writeFileSync(path.join(dir, 'atemplate', 'managed.json'), JSON.stringify({ files: ['.github/workflows/atemplate.yml'] }));
  writeFileSync(path.join(dir, 'atemplate', 'manifest.json'), JSON.stringify({ atemplateRef: ref }));
  writeFileSync(path.join(dir, '.github', 'workflows', 'atemplate.yml'), workflow);
  writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ scripts: { a: '1' } }));
  writeFileSync(path.join(dir, CUSTOM.srcFile), CUSTOM.srcText);
  return dir;
}

test('upgrade の採点: 正解と同じなら合格し、空行と行末の空白の違いは問わない', () => {
  const root = temporary('up-');
  const answer = app(path.join(root, 'answer'), 'a: 1\n\nb: 2\n', 'new');
  assert.equal(grade(answer, answer, 'new').pass, true);
  const spaced = app(path.join(root, 'spaced'), 'a: 1  \nb: 2\n\n', 'new');
  assert.equal(grade(spaced, answer, 'new').pass, true);
  writeFileSync(path.join(answer, 'package.json'), JSON.stringify({ scripts: { a: '1', b: '2' } }));
  writeFileSync(path.join(spaced, 'package.json'), JSON.stringify({ scripts: { b: '2', a: '1' } }));
  assert.equal(grade(spaced, answer, 'new').pass, true, 'package.json のキーの順序は問わない');
});

test('upgrade の採点: 内容の違い、衝突の印、古い ref、消えた利用者のファイルで落ちる', () => {
  const root = temporary('up-');
  const answer = app(path.join(root, 'answer'), 'a: 1\nb: 2\n', 'new');
  const failing = (name: string, dir: string) => {
    const graded = grade(dir, answer, 'new');
    assert.equal(graded.pass, false);
    assert.ok(graded.checks.some((check) => !check.ok && check.name.includes(name)), name);
  };
  failing('管理ファイル', app(path.join(root, 'lost'), 'a: 1\n', 'new'));
  failing('衝突の印', app(path.join(root, 'marker'), '<<<<<<< アプリ\na: 1\nb: 2\n', 'new'));
  failing('atemplateRef', app(path.join(root, 'old'), 'a: 1\nb: 2\n', 'old'));
  const removed = path.join(root, 'removed');
  cpSync(answer, removed, { recursive: true });
  writeFileSync(path.join(removed, CUSTOM.srcFile), '');
  failing('利用者のファイル', removed);
  const pkg = path.join(root, 'pkg');
  cpSync(answer, pkg, { recursive: true });
  writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ scripts: {} }));
  failing('package.json', pkg);
});

test('upgrade を消すと、CLI の定義とスキルの upgrade コマンドへの言及が無くなる', async () => {
  const { removeUpgrade } = await import('../src/upgrade.ts');
  const root = temporary('rm-');
  const src = path.join(root, 'atemplate', 'vendor', 'atemplate', 'cli', 'src');
  const skills = path.join(root, 'skills');
  mkdirSync(src, { recursive: true });
  cpSync(path.resolve(import.meta.dirname, '..', '..', 'skills'), skills, { recursive: true });
  writeFileSync(path.join(src, 'commands.ts'), "export const COMMANDS = {\n  rules: {\n    run() {},\n  },\n  upgrade: {\n    summary: 'x',\n    async run() {\n      return 0;\n    },\n  },\n  quick: {\n    run() {},\n  },\n};\n");
  removeUpgrade(root, skills);
  const commands = readFileSync(path.join(src, 'commands.ts'), 'utf8');
  assert.doesNotMatch(commands, /upgrade/);
  assert.match(commands, /rules: \{/);
  assert.match(commands, /quick: \{/);
  const grep = (dir: string): string[] => {
    return readdirSync(dir).flatMap((name) => {
      const full = path.join(dir, name);
      return statSync(full).isDirectory() ? grep(full) : /atemplate upgrade/.test(readFileSync(full, 'utf8')) ? [full] : [];
    });
  };
  assert.deepEqual(grep(skills), []);
  assert.throws(() => removeUpgrade(root, skills), /upgrade の定義が無い/);
});
