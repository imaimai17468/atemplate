import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { ConfigError, parseConfig } from '../src/config.ts';

const FILE = '/app/.atemplate/verify.json';

const fixture = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', 'fixture', 'verify.json'), 'utf8')) as Record<
  string,
  unknown
>;

test('fixture の verify.json を読める', () => {
  const config = parseConfig(fixture, FILE);
  assert.deepEqual(Object.keys(config.users), ['alice', 'bob', 'carol', 'guest']);
  assert.equal(config.matrix.length, 3);
  assert.equal(config.twoUsers[0]?.write.action, 'fill');
  assert.equal(config.twoUsers[0]?.timeoutMs, 15_000);
});

test('storageState は .atemplate の親からの相対で読む', () => {
  const config = parseConfig({ users: { dave: { storageState: '.atemplate/users/dave.json' } } }, FILE);
  assert.deepEqual(config.users.dave, { kind: 'storageState', file: '/app/.atemplate/users/dave.json' });
});

test('1 人だけのシナリオは断る', () => {
  const json = {
    users: { alice: { button: 'A' } },
    twoUsers: [{ id: 'x', path: '/', writers: ['alice'], readers: [], denied: [], write: { role: 'textbox', name: 'T', value: '{value}' } }],
  };
  assert.throws(() => parseConfig(json, FILE), (error: unknown) => error instanceof ConfigError && /2 人以上/.test(error.message));
});

test('users に無い人を断る', () => {
  const json = {
    users: { alice: { button: 'A' } },
    twoUsers: [{ id: 'x', path: '/', writers: ['alice', 'bob'], write: { role: 'textbox', name: 'T', value: 'v' } }],
  };
  assert.throws(() => parseConfig(json, FILE), /bob が users に無い/);
});

test('fill に value が無ければ断る', () => {
  const json = {
    users: { alice: { button: 'A' }, bob: { button: 'B' } },
    twoUsers: [{ id: 'x', path: '/', writers: ['alice', 'bob'], write: { role: 'textbox', name: 'T' } }],
  };
  assert.throws(() => parseConfig(json, FILE), /value が必要/);
});

test('matrix には全ユーザーの期待が必要', () => {
  const json = {
    users: { alice: { button: 'A' }, bob: { button: 'B' } },
    matrix: [{ id: 'x', path: '/', read: { role: 'textbox', name: 'T' }, expect: { alice: 'read' } }],
  };
  assert.throws(() => parseConfig(json, FILE), /bob が無い/);
});

test('write があるのに書ける人がいない matrix を断る', () => {
  const json = {
    users: { alice: { button: 'A' } },
    matrix: [
      { id: 'x', path: '/', read: { role: 'textbox', name: 'T' }, write: { role: 'textbox', name: 'T', value: '{value}' }, expect: { alice: 'read' } },
    ],
  };
  assert.throws(() => parseConfig(json, FILE), /書き込めるユーザーがいない/);
});

const matrixWith = (write: unknown): unknown => ({
  users: { alice: { button: 'A' } },
  matrix: [{ id: 'x', path: '/', read: { role: 'combobox', name: 'S' }, write, expect: { alice: 'write' } }],
});

test('select は values の選択肢を 2 つ以上要る', () => {
  const ok = parseConfig(matrixWith({ role: 'combobox', name: 'S', action: 'select', values: ['todo', 'done'] }), FILE);
  assert.deepEqual(ok.matrix[0]?.write?.values, ['todo', 'done']);
  assert.throws(() => parseConfig(matrixWith({ role: 'combobox', name: 'S', action: 'select', value: 'done' }), FILE), /values に選択肢の value を 2 つ以上/);
  assert.throws(() => parseConfig(matrixWith({ role: 'combobox', name: 'S', action: 'select', values: ['done', 'done'] }), FILE), /2 つ以上/);
});

test('届いたかを確かめられない操作と、{value} の無い fill は断る', () => {
  for (const action of ['click', 'check', 'uncheck']) {
    assert.throws(() => parseConfig(matrixWith({ role: 'button', name: 'B', action }), FILE), /fill \/ select のどれか/);
  }
  assert.throws(() => parseConfig(matrixWith({ role: 'textbox', name: 'T', value: '固定' }), FILE), /\{value\} を含める/);
});

test('two-users の select は断り、matrix を案内する', () => {
  const json = {
    users: { alice: { button: 'A' }, bob: { button: 'B' } },
    twoUsers: [{ id: 'x', path: '/', writers: ['alice', 'bob'], write: { role: 'combobox', name: 'S', action: 'select', values: ['a', 'b'] } }],
  };
  assert.throws(() => parseConfig(json, FILE), /fill にする[\s\S]*matrix/);
});

const revokeScenario = (revoke: Record<string, unknown>, writers = ['alice', 'bob']): unknown => ({
  users: { alice: { button: 'A' }, bob: { button: 'B' }, carol: { button: 'C' } },
  twoUsers: [{ id: 'x', path: '/', writers, readers: ['carol'], write: { role: 'textbox', name: 'T', value: '{value}' }, revoke }],
});
const revokeBase = { user: 'bob', by: 'alice', path: '/members', steps: [{ role: 'button', name: 'bob を外す' }], restore: [{ role: 'button', name: 'bob を戻す' }] };

test('revoke を読む。to の既定は denied、操作の既定は click', () => {
  const config = parseConfig(revokeScenario(revokeBase), FILE);
  assert.deepEqual(config.twoUsers[0]?.revoke, { ...revokeBase, to: 'denied', steps: [{ role: 'button', name: 'bob を外す', action: 'click' }], restore: [{ role: 'button', name: 'bob を戻す', action: 'click' }] });
});

test('revoke の不正な形を断る', () => {
  const cases: Array<[unknown, RegExp]> = [
    [revokeScenario({ ...revokeBase, restore: [] }), /restore に画面の操作/],
    [revokeScenario({ ...revokeBase, by: 'bob' }), /別の人/],
    [revokeScenario({ ...revokeBase, user: 'dave' }), /dave が users に無い/],
    [revokeScenario({ ...revokeBase, to: 'none' }), /denied/],
    [revokeScenario({ ...revokeBase, user: 'carol', to: 'reader' }), /reader のときは user を writers/],
    [revokeScenario({ ...revokeBase }, ['bob']), /ほかに writers が 1 人以上/],
    [revokeScenario({ ...revokeBase, steps: [{ role: 'button', name: 'x', action: 'press' }] }), /click \/ fill/],
    [revokeScenario({ ...revokeBase, steps: [{ role: 'textbox', name: 'x', action: 'fill' }] }), /value/],
  ];
  for (const [json, message] of cases) {
    assert.throws(() => parseConfig(json, FILE), (error: unknown) => error instanceof ConfigError && message.test(error.message), String(message));
  }
});
