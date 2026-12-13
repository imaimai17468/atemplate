import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { findFormalRunner, planFormal } from '../src/formal.ts';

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

function app(withExpect: boolean): string {
  const dir = temporary('atemplate-formal-');
  mkdirSync(path.join(dir, 'src'));
  if (withExpect) {
    mkdirSync(path.join(dir, '.atemplate'));
    writeFileSync(path.join(dir, '.atemplate', 'formal.expect.json'), '{}');
  }
  return dir;
}

function runner(withModules: boolean): string {
  const dir = temporary('atemplate-formal-runner-');
  writeFileSync(path.join(dir, 'run.ts'), '');
  if (withModules) mkdirSync(path.join(dir, 'node_modules'));
  return path.join(dir, 'run.ts');
}

test('リポジトリでは formal/run.ts を見つける', () => {
  assert.equal(findFormalRunner(), path.resolve(import.meta.dirname, '..', '..', '..', 'formal', 'run.ts'));
});

test('期待の表が無いアプリでは失敗にする', () => {
  const plan = planFormal(app(false), runner(true));
  assert.equal(plan.ok, false);
  assert.match(plan.ok ? '' : plan.message, /formal\.expect\.json が無い/);
});

test('実行部が無ければ失敗にし pnpm install を案内する', () => {
  const plan = planFormal(app(true), null);
  assert.equal(plan.ok, false);
  assert.match(plan.ok ? '' : plan.message, /pnpm install/);
});

test('依存が無ければ npm ci の後にアプリ用のモデルだけを検査する', () => {
  const run = runner(false);
  const plan = planFormal(app(true), run);
  assert.ok(plan.ok);
  assert.deepEqual(plan.steps.map((step) => step.command), ['npm', process.execPath]);
  assert.deepEqual(plan.steps[1]?.args, [run, '--app', 'src', '--expect', path.join('.atemplate', 'formal.expect.json'), '--only', 'AppPermissions']);
});

test('依存があれば npm ci を省く', () => {
  const plan = planFormal(app(true), runner(true));
  assert.ok(plan.ok);
  assert.equal(plan.steps.length, 1);
});
