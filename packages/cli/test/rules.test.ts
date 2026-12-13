import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { mergeAgents, parseRule, writeRules } from '../src/rules.ts';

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

const DOCS = 'https://raw.githubusercontent.com/arkorlab/reactive-state/abc/docs/';

test('frontmatter の name と description と paths を読む', () => {
  const rule = parseRule('x.md', '---\nname: app\ndescription: 説明\npaths:\n  - "src/app/**"\n  - src/x/**\n---\n本文\n');
  assert.deepEqual(rule, { name: 'app', description: '説明', paths: ['src/app/**', 'src/x/**'], body: '本文' });
  assert.throws(() => parseRule('y.md', '本文だけ'), /frontmatter/);
});

test('AGENTS.md の atemplate の段だけを差し替え、ほかの段は残す', () => {
  const next = '<!-- BEGIN:nextjs-agent-rules -->\nNext\n<!-- END:nextjs-agent-rules -->\n';
  const first = mergeAgents(next, '<!-- BEGIN:atemplate -->\nA\n<!-- END:atemplate -->');
  assert.match(first, /nextjs-agent-rules[\s\S]*BEGIN:atemplate/);
  const second = mergeAgents(first, '<!-- BEGIN:atemplate -->\nB\n<!-- END:atemplate -->');
  assert.doesNotMatch(second, /\nA\n/);
  assert.match(second, /\nB\n/);
  assert.match(second, /Next/);
});

test('各ハーネスの配置先に出力し、R: をバージョンの URL にし、原本が削除されたら削除する', () => {
  const app = temporary('atemplate-rules-');
  mkdirSync(path.join(app, 'atemplate', 'rules'), { recursive: true });
  writeFileSync(path.join(app, 'atemplate', 'rules', 'always.md'), '---\nname: always\ndescription: いつも\n---\n- 先に `R:ai/agents.md` を読む。\n');
  writeFileSync(path.join(app, 'atemplate', 'rules', 'app.md'), '---\nname: app\ndescription: app の判断\npaths:\n  - "src/app/**"\n---\n# app\n');
  assert.deepEqual(writeRules(app, DOCS, true).sort(), ['.claude/rules/atemplate-app.md', '.cursor/rules/atemplate-app.mdc', 'AGENTS.md', 'CLAUDE.md']);
  writeRules(app, DOCS, false);
  assert.deepEqual(writeRules(app, DOCS, true), []);
  assert.match(readFileSync(path.join(app, '.claude', 'rules', 'atemplate-app.md'), 'utf8'), /^---\npaths:\n {2}- "src\/app\/\*\*"\n---/);
  assert.match(readFileSync(path.join(app, '.cursor', 'rules', 'atemplate-app.mdc'), 'utf8'), /globs: src\/app\/\*\*\nalwaysApply: false/);
  const agents = readFileSync(path.join(app, 'AGENTS.md'), 'utf8');
  assert.match(agents, new RegExp(`${DOCS.replaceAll('/', '\\/').replaceAll('.', '\\.')}ai/agents\\.md`));
  assert.match(agents, /`src\/app\/\*\*` → `atemplate\/rules\/app\.md`/);
  assert.equal(readFileSync(path.join(app, 'CLAUDE.md'), 'utf8'), '@AGENTS.md\n');
  writeFileSync(path.join(app, 'atemplate', 'rules', 'app.md'), '---\nname: app\ndescription: app の判断\npaths:\n  - "src/app/**"\n---\n# 直した\n');
  assert.ok(writeRules(app, DOCS, true).includes('.claude/rules/atemplate-app.md'));
});
