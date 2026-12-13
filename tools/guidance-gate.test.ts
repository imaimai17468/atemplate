import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { checkBody, checkPush, guidanceHash, markBlock, record, touchesGuidance } from './guidance-gate.ts';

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

function write(dir: string, file: string, text: string): void {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}

function repo(): { dir: string; base: string } {
  const dir = temporary('gate-');
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'AGENTS.md', 'a\n');
  write(dir, 'skills/x/SKILL.md', 'x\n');
  write(dir, 'src/a.ts', 'a\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'base');
  return { dir, base: git(dir, 'rev-parse', 'HEAD') };
}

function commit(dir: string, file: string, text: string): string {
  write(dir, file, text);
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', file);
  return git(dir, 'rev-parse', 'HEAD');
}

test('エージェント向けの文に触れたかをディレクトリで判定する', () => {
  const { dir, base } = repo();
  const code = commit(dir, 'src/a.ts', 'b\n');
  assert.equal(touchesGuidance(dir, base, code), false);
  const skill = commit(dir, 'skills/y/SKILL.md', 'new\n');
  assert.equal(touchesGuidance(dir, base, skill), true);
});

test('ハッシュは対象のファイルの内容だけで決まる', () => {
  const { dir, base } = repo();
  const code = commit(dir, 'src/a.ts', 'b\n');
  assert.equal(guidanceHash(dir, code), guidanceHash(dir, base));
  const rules = commit(dir, 'AGENTS.md', 'changed\n');
  assert.notEqual(guidanceHash(dir, rules), guidanceHash(dir, base));
});

test('測定の結果が無ければ push を止め、合格の結果があれば通す', () => {
  const { dir, base } = repo();
  const cache = temporary('gate-cache-');
  const head = commit(dir, 'skills/x/SKILL.md', 'changed\n');
  const blocked = checkPush(dir, base, head, cache);
  assert.equal(blocked.ok, false);
  assert.match(blocked.message, /node evals\/src\/prose\.ts --compare/);
  record(cache, guidanceHash(dir, head), { verdict: 'regressed', summary: '' });
  assert.equal(checkPush(dir, base, head, cache).ok, false);
  record(cache, guidanceHash(dir, head), { verdict: 'ok', summary: '| 表 |' });
  const passed = checkPush(dir, base, head, cache);
  assert.equal(passed.ok, true);
  assert.ok(passed.message.includes(markBlock(guidanceHash(dir, head))));
  record(cache, guidanceHash(dir, head), { verdict: 'unmeasured', summary: '' });
  assert.ok(checkPush(dir, base, head, cache).message.includes('verdict=unmeasured'));
  assert.equal(checkPush(dir, base, commit(dir, 'src/a.ts', 'c\n'), temporary('gate-cache-')).ok, false);
});

test('文に触れない push は結果が無くても通す', () => {
  const { dir, base } = repo();
  const cache = temporary('gate-cache-');
  assert.equal(checkPush(dir, base, commit(dir, 'src/a.ts', 'b\n'), cache).ok, true);
});

test('PR の説明の印を、先頭のコミットのハッシュと照合する', () => {
  const { dir, base } = repo();
  const head = commit(dir, 'AGENTS.md', 'changed\n');
  assert.equal(checkBody(dir, base, head, 'no block').ok, false);
  assert.equal(checkBody(dir, base, head, markBlock(guidanceHash(dir, base))).ok, false);
  assert.equal(checkBody(dir, base, head, `説明\n${markBlock(guidanceHash(dir, head))}\n`).ok, true);
  assert.equal(checkBody(dir, base, head, markBlock(guidanceHash(dir, head), 'unmeasured')).ok, true);
  assert.equal(checkBody(dir, base, head, `<!-- guidance-eval hash=${guidanceHash(dir, head)} verdict=regressed -->`).ok, false);
  const code = commit(dir, 'src/a.ts', 'b\n');
  assert.equal(checkBody(dir, head, code, '').ok, true);
});
