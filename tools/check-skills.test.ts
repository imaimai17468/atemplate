import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { linkProblems } from './check-skills.ts';

function repo(): { root: string; skills: string; file: string } {
  const root = mkdtempSync(path.join(tmpdir(), 'check-skills-'));
  for (const file of ['formal/run.ts', 'docs/design.md', 'skills/b/SKILL.md']) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), 'x\n');
  }
  mkdirSync(path.join(root, 'skills/a/playbooks'), { recursive: true });
  return { root, skills: path.join(root, 'skills'), file: path.join(root, 'skills/a/SKILL.md') };
}

test('スキルのフォルダの外を指す参照は、リポジトリに実在しても失敗する', () => {
  const { root, skills, file } = repo();
  const problems = linkProblems(file, '`../../formal/run.ts` と [設計](../../docs/design.md)\n', root, skills);
  assert.equal(problems.length, 2);
  assert.match(problems[0] ?? '', /外を指すリンク \.\.\/\.\.\/docs\/design\.md/);
  assert.match(problems[1] ?? '', /外を指す参照 \.\.\/\.\.\/formal\/run\.ts/);
});

test('サブフォルダのファイルの参照もスキルのフォルダから解決する', () => {
  const { root, skills } = repo();
  const file = path.join(root, 'skills/a/playbooks/x.md');
  assert.deepEqual(linkProblems(file, '`../b/SKILL.md`\n', root, skills), []);
  assert.match(linkProblems(file, '`../../formal/run.ts`\n', root, skills)[0] ?? '', /外を指す参照/);
});

test('ほかのスキルへの参照と <formal> の参照は通り、無いものは失敗する', () => {
  const { root, skills, file } = repo();
  assert.deepEqual(linkProblems(file, '`../b/SKILL.md` と [b](../b/SKILL.md) と `<formal>/run.ts`\n', root, skills), []);
  const problems = linkProblems(file, '`../c/SKILL.md` と `<formal>/models/X.tla`\n', root, skills);
  assert.deepEqual(problems.map((problem) => problem.replace(/^.*: /, '')), ['参照先が無い ../c/SKILL.md', 'formal/ に無い <formal>/models/X.tla']);
});

test('スキルの外の文書は skills/ の外へのリンクを許す', () => {
  const { root } = repo();
  assert.deepEqual(linkProblems(path.join(root, 'docs/design.md'), '[a](../skills/b/SKILL.md)\n', root, null), []);
});
