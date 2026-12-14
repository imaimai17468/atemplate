import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';

import { chromium } from 'playwright-core';

import { parseConfig, type VerifyConfig } from '../src/config.ts';
import { runMatrix, type ComponentResult } from '../src/matrix.ts';
import { runTwoUsers, type ScenarioResult } from '../src/two-users.ts';
import { startRevokeApp, type Bug } from './revoke-app.ts';

// Chromium が無い環境（CI の packages）では飛ばす。e2e は ATEMPLATE_REQUIRE_BROWSER=1 で実行し、無ければ失敗にする。
const browserMissing = !existsSync(chromium.executablePath()) && process.env.ATEMPLATE_REQUIRE_BROWSER !== '1';

const USERS = {
  alice: { button: 'Alice としてサインイン' },
  bob: { button: 'Bob としてサインイン' },
  carol: { button: 'Carol としてサインイン' },
};

function config(to: 'denied' | 'reader'): VerifyConfig {
  const [steps, restore] =
    to === 'denied'
      ? [[{ role: 'button', name: 'bob を外す' }], [{ role: 'button', name: 'bob を戻す' }]]
      : [[{ role: 'checkbox', name: 'bob の編集権限', action: 'uncheck' }], [{ role: 'checkbox', name: 'bob の編集権限', action: 'check' }]];
  return parseConfig(
    {
      users: USERS,
      twoUsers: [
        {
          id: 'title',
          path: '/doc',
          writers: ['alice', 'bob'],
          readers: [],
          denied: ['carol'],
          write: { role: 'textbox', name: 'タイトル', action: 'fill', value: '{value}' },
          timeoutMs: 4_000,
          revoke: { user: 'bob', by: 'alice', to, path: '/members', steps, restore },
        },
      ],
    },
    '/app/.atemplate/verify.json',
  );
}

let out = '';
before(() => {
  out = mkdtempSync(path.join(tmpdir(), 'atemplate-revoke-'));
});
after(() => {
  rmSync(out, { recursive: true, force: true });
});

async function run(bug: Bug, to: 'denied' | 'reader'): Promise<ScenarioResult> {
  const app = await startRevokeApp(bug);
  try {
    const [result] = await runTwoUsers(config(to), app.url, out);
    assert.ok(result !== undefined);
    return result;
  } finally {
    await app.close();
  }
}

const failed = (result: ScenarioResult): string[] => (result.revoke?.checks ?? []).filter((check) => !check.ok).map((check) => check.name);

test('正しいアプリでは、外した人に値が届かず書き込みも通らない', { skip: browserMissing }, async () => {
  const result = await run('none', 'denied');
  assert.deepEqual(failed(result), []);
  assert.equal(result.ok, true);
  assert.equal(result.revoke?.restored, true);
});

test('正しいアプリでは、書く権限を外した人に値が届き続け、書き込みは通らない', { skip: browserMissing }, async () => {
  const result = await run('none', 'reader');
  assert.deepEqual(failed(result), []);
  assert.equal(result.ok, true);
});

test('取り消した後も書き込みが通るアプリで落ちる', { skip: browserMissing }, async () => {
  const result = await run('write-after-revoke', 'denied');
  assert.equal(result.ok, false);
  assert.deepEqual(failed(result), ['bob の書き込みが通らない']);
});

test('書く権限を外した後も書き込みが通るアプリで落ちる', { skip: browserMissing }, async () => {
  const result = await run('write-after-revoke', 'reader');
  assert.equal(result.ok, false);
  assert.deepEqual(failed(result), ['bob の書き込みが通らない']);
});

test('取り消した後も開いたタブに値が届くアプリで落ちる', { skip: browserMissing }, async () => {
  const result = await run('leak-after-revoke', 'denied');
  assert.equal(result.ok, false);
  assert.deepEqual(failed(result), ['bob タブ1 に届かない', 'bob タブ2 に届かない', 'bob の応答に届かない']);
});

test('元の値に戻す書き込みが保存されないアプリで、two-users が戻らなかったとして落ちる', { skip: browserMissing }, async () => {
  const result = await run('lose-restore', 'denied');
  assert.equal(result.restored, false);
  assert.equal(result.ok, false);
});

function matrixConfig(): VerifyConfig {
  return parseConfig(
    {
      users: USERS,
      matrix: [
        {
          id: 'title',
          path: '/doc',
          read: { role: 'textbox', name: 'タイトル' },
          write: { role: 'textbox', name: 'タイトル', action: 'fill', value: '{value}' },
          expect: { alice: 'write', bob: 'write', carol: 'none' },
          timeoutMs: 4_000,
        },
      ],
    },
    '/app/.atemplate/verify.json',
  );
}

async function runMatrixOn(bug: Bug): Promise<ComponentResult> {
  const app = await startRevokeApp(bug);
  try {
    const [result] = await runMatrix(matrixConfig(), app.url, out);
    assert.ok(result !== undefined);
    return result;
  } finally {
    await app.close();
  }
}

test('正しいアプリでは、matrix が書いた値を元に戻したと確かめる', { skip: browserMissing }, async () => {
  const result = await runMatrixOn('none');
  assert.equal(result.restored, true);
  assert.equal(result.ok, true);
});

test('元の値に戻す書き込みが保存されないアプリで、matrix が戻らなかったとして落ちる', { skip: browserMissing }, async () => {
  const result = await runMatrixOn('lose-restore');
  assert.equal(result.restored, false);
  assert.equal(result.ok, false);
});
