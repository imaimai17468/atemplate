import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { checkPrePush, hasPassed, ready, recordPassed, workingTree } from '../src/gate.ts';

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

function app(): string {
  const dir = temporary('atemplate-gate-');
  git(dir, 'init', '-q');
  writeFileSync(path.join(dir, '.gitignore'), '/.atemplate/passed/\n');
  writeFileSync(path.join(dir, 'a.ts'), 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'init');
  return dir;
}

const input = (dir: string): string => `refs/heads/main ${git(dir, 'rev-parse', 'HEAD')} refs/heads/main ${'0'.repeat(40)}\n`;

test('検証の記録が無いコミットの push は失敗にする', () => {
  const dir = app();
  const result = checkPrePush(dir, input(dir));
  assert.equal(result.ok, false);
  assert.match(result.message, /pnpm atemplate ready/);
});

test('記録した作業ツリーと同じ内容のコミットは push できる', () => {
  const dir = app();
  writeFileSync(path.join(dir, 'b.ts'), 'b\n');
  recordPassed(dir, workingTree(dir), ['pnpm check']);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'b');
  assert.equal(checkPrePush(dir, input(dir)).ok, true);
});

test('記録の後に作業ツリーを変えてコミットすると失敗にする', () => {
  const dir = app();
  recordPassed(dir, workingTree(dir), ['pnpm check']);
  writeFileSync(path.join(dir, 'a.ts'), 'changed\n');
  git(dir, 'commit', '-qam', 'change');
  assert.equal(checkPrePush(dir, input(dir)).ok, false);
});

test('ブランチの削除の push は対象外', () => {
  const dir = app();
  assert.equal(checkPrePush(dir, `(delete) ${'0'.repeat(40)} refs/heads/old ${'1'.repeat(40)}\n`).ok, true);
});

const quiet = <T>(run: () => T): T => {
  const { log, error } = console;
  console.log = () => {};
  console.error = () => {};
  try {
    return run();
  } finally {
    console.log = log;
    console.error = error;
  }
};

/** ready の段を差し替えて実行する。compile は .reactive/ を書き直す処理、step は各段で作業ツリーに加える変更。 */
function runReady(dir: string, compile: () => void, step: (name: string) => void): number {
  return quiet(() =>
    ready(dir, {
      full: true,
      writeGenerated: compile,
      runStep: (_app, each) => {
        step(each.name);
        return 0;
      },
    }),
  );
}

test('ready は記録の前に .reactive/ を書き直すので、ソースを変えた後の 1 回目で記録できる', () => {
  const dir = app();
  writeFileSync(path.join(dir, 'a.ts'), 'source changed\n');
  // コンパイラはソースから決まる生成物を書く。ビルドは同じ内容を書くので作業ツリーは変わらない。
  const generate = (): void => {
    mkdirSync(path.join(dir, '.reactive'), { recursive: true });
    writeFileSync(path.join(dir, '.reactive', 'authority.mts'), 'export const buildId = "b_2";\n');
  };
  const status = runReady(dir, generate, (name) => {
    if (name === 'pnpm build') generate();
  });
  assert.equal(status, 0);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'source and generated');
  assert.equal(checkPrePush(dir, input(dir)).ok, true);
});

test('ready の実行中にソースが変わったら記録しない', () => {
  const dir = app();
  const status = runReady(dir, () => {}, (name) => {
    if (name === 'pnpm check') writeFileSync(path.join(dir, 'a.ts'), 'changed by a step\n');
  });
  assert.equal(status, 1);
  assert.equal(hasPassed(dir, workingTree(dir)), false);
});

test('ready の実行中に .reactive/ がコンパイラと違う内容に変わったら記録しない', () => {
  const dir = app();
  const status = runReady(
    dir,
    () => {
      mkdirSync(path.join(dir, '.reactive'), { recursive: true });
      writeFileSync(path.join(dir, '.reactive', 'authority.mts'), 'export const buildId = "b_1";\n');
    },
    (name) => {
      if (name === 'pnpm build') writeFileSync(path.join(dir, '.reactive', 'authority.mts'), 'export const buildId = "b_other";\n');
    },
  );
  assert.equal(status, 1);
});
