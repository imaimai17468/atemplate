import assert from 'node:assert/strict';
import { test } from 'node:test';

import { retryOnce, together } from '../src/browser.ts';

const never = new Promise<never>(() => {});
const failLater = (message: string): Promise<never> => new Promise((_, reject) => setTimeout(() => reject(new Error(message)), 10));

test('操作が終わらないまま待ちが時間切れになったら、受け取られる失敗にする', async () => {
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(together(failLater('Timeout 60000ms exceeded'), never), /Timeout/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('操作が失敗したら待ちを待たずに失敗にする', async () => {
  await assert.rejects(together(never, failLater('element intercepts pointer events')), /intercepts/);
});

test('1 回目が失敗しても、やり直して通れば結果を返す', async () => {
  let calls = 0;
  let resets = 0;
  const result = await retryOnce(
    async () => {
      calls += 1;
      if (calls === 1) throw new Error('first');
      return 'ok';
    },
    async () => {
      resets += 1;
    },
    'alice のサインイン',
  );
  assert.equal(result, 'ok');
  assert.equal(resets, 1);
});

test('2 回とも失敗したら両方の理由を付けて失敗にする', async () => {
  let calls = 0;
  await assert.rejects(
    retryOnce(
      async () => {
        calls += 1;
        throw new Error(`attempt ${calls}`);
      },
      async () => {},
      'alice のサインイン',
    ),
    (error: Error) => /alice のサインインが 2 回とも/.test(error.message) && /attempt 1/.test(error.message) && /attempt 2/.test(error.message),
  );
});
