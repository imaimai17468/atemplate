import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import type { Expectation } from '../src/checks.ts';
import { settle } from '../src/report.ts';
import type { TlcResult } from '../src/tlc.ts';

/** runTlc と同じく $TMPDIR に作る作業ディレクトリ。テストの終わりに残りを消す。 */
const made: string[] = [];
function workDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'atemplate-formal-report-test-'));
  writeFileSync(path.join(dir, 'AppPermissions.tla'), '---- MODULE AppPermissions ----\n====\n');
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function result(outcome: 'pass' | 'violation', dir: string): TlcResult {
  return {
    outcome,
    invariant: outcome === 'violation' ? 'WritesFollowRule' : null,
    exitCode: outcome === 'pass' ? 0 : 12,
    distinctStates: 12,
    trace: outcome === 'violation' ? 'State 1: <Initial predicate>' : '',
    output: outcome === 'violation' ? 'Error: Invariant WritesFollowRule is violated.\nState 1: <Initial predicate>' : 'Model checking completed. No error has been found.',
    workDir: dir,
  };
}

const BROKEN: Expectation = { result: 'violation', invariant: 'WritesFollowRule', kind: 'broken' };
const PASS: Expectation = { result: 'pass' };

test('期待どおりに破れた検査は作業ディレクトリを消し、パスを出さない', () => {
  const dir = workDir();
  const outcome = settle('AppPermissions_broken_x', BROKEN, result('violation', dir));
  assert.equal(outcome.expected, true);
  assert.equal(existsSync(dir), false);
  assert.ok(!outcome.line.includes(dir), outcome.line);
  assert.match(outcome.line, /^ok {6}AppPermissions_broken_x: WritesFollowRule が破れた 12 状態$/);
});

test('期待どおりに通った検査は作業ディレクトリを消し、残したときだけのパスを出さない', () => {
  const dir = workDir();
  const outcome = settle('AppPermissions', PASS, result('pass', dir), ' WritesFollowRule', (kept) => ` モデル: ${path.join(kept, 'AppPermissions.tla')}`);
  assert.equal(outcome.expected, true);
  assert.equal(existsSync(dir), false);
  assert.ok(!outcome.line.includes(dir), outcome.line);
});

test('期待と違ったときは out.txt を残し、残したモデルのパスも出す (--app で破れたとき)', () => {
  const dir = workDir();
  const outcome = settle('AppPermissions', PASS, result('violation', dir), ' WritesFollowRule', (kept) => ` モデル: ${path.join(kept, 'AppPermissions.tla')}`);
  assert.equal(outcome.expected, false);
  const out = path.join(dir, 'out.txt');
  assert.match(readFileSync(out, 'utf8'), /WritesFollowRule is violated/);
  assert.ok(outcome.line.includes(`出力: ${out}`), outcome.line);
  assert.ok(outcome.line.includes(`モデル: ${path.join(dir, 'AppPermissions.tla')}`), outcome.line);
  assert.ok(existsSync(path.join(dir, 'AppPermissions.tla')));
});

test('破れるはずの検査が通ったときも out.txt を残す', () => {
  const dir = workDir();
  const outcome = settle('AppPermissions_broken_x', BROKEN, result('pass', dir));
  assert.equal(outcome.expected, false);
  assert.ok(existsSync(path.join(dir, 'out.txt')));
});

test('keep なら期待どおりに破れた検査も out.txt を残してパスを出す', () => {
  const dir = workDir();
  const outcome = settle('Finding_x', BROKEN, result('violation', dir), '', (kept) => ` モデル: ${path.join(kept, 'AppPermissions.tla')}`, true);
  assert.equal(outcome.expected, true);
  const out = path.join(dir, 'out.txt');
  assert.match(readFileSync(out, 'utf8'), /WritesFollowRule is violated/);
  assert.ok(outcome.line.includes(`出力: ${out}`), outcome.line);
  assert.ok(outcome.line.includes(`モデル: ${path.join(dir, 'AppPermissions.tla')}`), outcome.line);
});
