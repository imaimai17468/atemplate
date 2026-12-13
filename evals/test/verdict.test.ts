import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compareConditions, readFiles, relevantTasks, type Scored, type Scores } from '../src/verdict.ts';

const all = (value: number): Scores => ({ terms: value, clarity: value, accuracy: value, rules: value });
const runs = (task: string, condition: 'base' | 'head', values: readonly Scores[]): Scored[] => values.map((scores) => ({ task, condition, scores }));
const TASKS = ['a', 'b'];

test('どの観点も下がらなければ regressed にしない', () => {
  const judged = TASKS.flatMap((task) => [...runs(task, 'base', [all(3), all(3), all(4)]), ...runs(task, 'head', [all(3), all(4), all(3)])]);
  const result = compareConditions(judged, TASKS);
  assert.equal(result.regressed, false);
  assert.deepEqual(result.runs, { base: 6, head: 6 });
});

test('1 つの観点だけが全部の回で 2 点下がれば regressed（誤った手順を想定）', () => {
  const wrong = { ...all(3), accuracy: 1 };
  const judged = TASKS.flatMap((task) => [...runs(task, 'base', [all(3), all(3), all(3)]), ...runs(task, 'head', [wrong, wrong, wrong])]);
  const result = compareConditions(judged, TASKS);
  assert.equal(result.worst, 'accuracy');
  assert.equal(result.drops.accuracy, 2);
  assert.ok(result.p <= 0.05);
  assert.equal(result.regressed, true);
});

test('1 回だけ低い採点では、低下が 1 点以上でも p が大きく regressed にしない', () => {
  const judged = [...runs('a', 'base', [all(3), all(3)]), ...runs('a', 'head', [all(3), all(1)])];
  const result = compareConditions(judged, ['a']);
  assert.equal(result.drops.terms, 1);
  assert.equal(result.regressed, false);
});

test('総合の低下が 0.5 点未満で、どの観点も 1 点未満なら、全部の回で下がっても regressed にしない', () => {
  const lower = { ...all(3), terms: 2.5 } as Scores;
  const judged = TASKS.flatMap((task) => [...runs(task, 'base', [all(3), all(3), all(3)]), ...runs(task, 'head', [lower, lower, lower])]);
  assert.equal(compareConditions(judged, TASKS).regressed, false);
});

test('入れ替えが多いときは無作為に選び、種が同じなら同じ p になる', () => {
  const many = (value: number): Scores[] => Array.from({ length: 12 }, (_, index) => all(index % 2 === 0 ? value : value + 1));
  const judged = TASKS.flatMap((task) => [...runs(task, 'base', many(3)), ...runs(task, 'head', many(2))]);
  const first = compareConditions(judged, TASKS, 7);
  assert.equal(first.p, compareConditions(judged, TASKS, 7).p);
  assert.equal(first.regressed, true);
});

test('採点の無い回と、片方の条件しかない課題は数えない', () => {
  const judged: Scored[] = [...runs('a', 'base', [all(3)]), { task: 'a', condition: 'head', scores: null }, ...runs('b', 'base', [all(3)]), ...runs('b', 'head', [all(3)])];
  const result = compareConditions(judged, TASKS);
  assert.deepEqual(result.tasks, ['b']);
  assert.equal(result.regressed, false);
  assert.equal(compareConditions(judged, []).regressed, false);
});

test('読んだファイルは Read と Bash で判定し、AGENTS.md と CLAUDE.md は常に読んだとみなす', () => {
  const changed = ['skills/x/playbooks/ship.md', 'AGENTS.md'];
  assert.deepEqual(readFiles([], changed), ['AGENTS.md']);
  assert.deepEqual(readFiles([{ name: 'Read', path: 'skills/x/playbooks/ship.md' }], ['skills/x/playbooks/ship.md']), ['skills/x/playbooks/ship.md']);
  assert.deepEqual(readFiles([{ name: 'Bash', command: 'sed -n 1,20p skills/x/playbooks/ship.md' }], ['skills/x/playbooks/ship.md']), ['skills/x/playbooks/ship.md']);
  assert.deepEqual(readFiles([{ name: 'Glob', path: 'skills/x' }, { name: 'Grep', path: 'skills/x/playbooks' }], ['skills/x/playbooks/ship.md']), []);
  assert.deepEqual(readFiles([{ name: 'Bash', command: 'head -20 skills/x/playbooks/*.md' }], ['skills/x/playbooks/ship.md']), ['skills/x/playbooks/ship.md']);
  assert.deepEqual(readFiles([{ name: 'Bash', command: 'cat ./skills/**/*.md' }], ['skills/x/playbooks/ship.md']), ['skills/x/playbooks/ship.md']);
  assert.deepEqual(readFiles([{ name: 'Bash', command: 'cat skills/*/SKILL.md; ls skills/x/playbooks' }], ['skills/x/playbooks/ship.md']), []);
  const tasks = relevantTasks(
    [
      { task: 'a', calls: [{ name: 'Read', path: 'README.md' }] },
      { task: 'b', calls: [{ name: 'Read', path: 'skills/x/playbooks/ship.md' }] },
    ],
    ['skills/x/playbooks/ship.md'],
  );
  assert.deepEqual(tasks, ['b']);
});

test('どの観点も 1 点未満でも、全部が少しずつ下がって総合が 0.5 点以上下がれば regressed', () => {
  const lower = { terms: 2.25, clarity: 2.25, accuracy: 2.25, rules: 2.25 } as Scores;
  const judged = TASKS.flatMap((task) => [...runs(task, 'base', [all(3), all(3), all(3)]), ...runs(task, 'head', [lower, lower, lower])]);
  const result = compareConditions(judged, TASKS);
  assert.equal(result.overall, 0.75);
  assert.equal(result.regressed, true);
});
