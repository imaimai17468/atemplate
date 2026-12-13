import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { ADDED_RULES, agentsFor, appNotWorse, decide, median, parseStream, poolMeasurements, summarize, type Judged, type Measurement, type Scores } from '../src/prose.ts';

const AGENTS = readFileSync(path.join(import.meta.dirname, '..', '..', 'AGENTS.md'), 'utf8');

test('条件 A は記述ルールに 2 行を足し、C は節を除き、B は変えない', () => {
  assert.equal(agentsFor('B', AGENTS), AGENTS);
  const a = agentsFor('A', AGENTS);
  for (const line of ADDED_RULES) assert.ok(a.includes(line));
  assert.ok(a.includes('## 構成'));
  const c = agentsFor('C', AGENTS);
  assert.ok(!c.includes('## 記述ルール'));
  assert.ok(!c.includes('一文は短くします'));
  assert.ok(c.includes('## 構成'));
});

test('記述ルールの節が無い AGENTS.md では止める', () => {
  assert.throws(() => agentsFor('A', '# x\n\n## 構成\n- a\n'), /記述ルール/);
});

test('中央値', () => {
  assert.equal(median([3, 1, 2]), 2);
  assert.equal(median([4, 1, 2, 3]), 2.5);
});

const all = (value: number): Scores => ({ terms: value, clarity: value, accuracy: value, rules: value });
const runs = (condition: 'A' | 'B' | 'C', values: readonly number[]): Judged[] =>
  values.map((value, index) => ({ task: 't', condition, trial: index + 1, scores: all(value), reason: '' }));

test('1 点以上高く、どの観点も下がらない場合だけ残す', () => {
  assert.deepEqual(
    { ...decide([...runs('A', [4, 4, 4]), ...runs('B', [3, 3, 3]), ...runs('C', [3, 3, 3])]), summaries: undefined },
    { addedRules: true, existingRules: false, summaries: undefined },
  );
  const worse: Judged[] = [
    ...runs('A', [5, 5, 5]).map((each) => ({ ...each, scores: { ...all(5), accuracy: 2 } })),
    ...runs('B', [3, 3, 3]),
    ...runs('C', [1, 1, 1]),
  ];
  const result = decide(worse);
  assert.equal(result.addedRules, false);
  assert.equal(result.existingRules, true);
});

test('採点に失敗した回は数えず、採点が無ければ残さない', () => {
  const failed: Judged[] = [{ task: 't', condition: 'A', trial: 1, scores: null, reason: '' }, ...runs('B', [1])];
  assert.equal(decide(failed).addedRules, false);
});

test('アプリの課題は head の合格数が 2 以上下がれば不合格', () => {
  assert.equal(appNotWorse(2, 2), true);
  assert.equal(appNotWorse(1, 2), true);
  assert.equal(appNotWorse(0, 2), false);
  assert.equal(appNotWorse(2, 5, 2), true);
  assert.equal(appNotWorse(1, 5, 2), false);
});

const scored = (task: string, condition: 'base' | 'head', values: readonly number[]): Judged[] =>
  values.map((value, index) => ({ task, condition, trial: index + 1, scores: all(value), reason: '' }));

test('stream-json から費用と、作業場所からの相対パスのツールの呼び出しを取り出す', () => {
  const lines = [
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/private/var/x/skills/a/SKILL.md' } }] } }),
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'a' }, { type: 'tool_use', name: 'Bash', input: { command: 'cat README.md' } }] } }),
    'not json',
    JSON.stringify({ type: 'result', total_cost_usd: 0.25 }),
  ];
  assert.deepEqual(parseStream(lines.join('\n'), ['/var/x', '/private/var/x']), {
    cost: 0.25,
    calls: [{ name: 'Read', path: 'skills/a/SKILL.md' }, { name: 'Bash', command: 'cat README.md' }],
  });
});

test('どの課題も変更したファイルを読まなければ unmeasured にし、読まなかった課題を示す', () => {
  const judged = [...scored('readme-upgrade', 'base', [4, 4, 4]), ...scored('readme-upgrade', 'head', [1, 1, 1])];
  const unread = poolMeasurements([{ baseHash: 'b', judged, relevant: [], app: [{ task: 'two-tabs', base: 3, head: 3, trials: 3 }] }], ['skills/x/ship.md']);
  assert.equal(unread.verdict, 'unmeasured');
  assert.match(unread.summary, /読まなかったため、判定から外した（readme-upgrade、skill-cache）/);
  const read = poolMeasurements([{ baseHash: 'b', judged, relevant: ['readme-upgrade'], app: [] }], ['AGENTS.md']);
  assert.equal(read.verdict, 'regressed');
  assert.match(read.summary, /判定から外した課題: skill-cache/);
});

test('アプリの課題が悪化すれば、書く課題を測れなくても regressed', () => {
  const result = poolMeasurements([{ baseHash: 'b', judged: [], relevant: [], app: [{ task: 'two-tabs', base: 3, head: 1, trials: 3 }] }], ['skills/x/SKILL.md']);
  assert.equal(result.verdict, 'regressed');
});

test('測り直しは前の測定に足して判定する。運よく 1 回良くても悪化は消えない', () => {
  const bad: Measurement = { baseHash: 'b', judged: [...scored('t', 'base', [4, 4, 4]), ...scored('t', 'head', [2, 2, 2])], relevant: ['t'], app: [] };
  const lucky: Measurement = { baseHash: 'b', judged: [...scored('t', 'base', [4, 4, 4]), ...scored('t', 'head', [4, 4, 4])], relevant: ['t'], app: [] };
  assert.equal(poolMeasurements([lucky], ['AGENTS.md']).verdict, 'ok');
  assert.equal(poolMeasurements([bad, lucky, bad], ['AGENTS.md']).verdict, 'regressed');
});
