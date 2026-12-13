import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { DEFAULT_RULES, globToRegExp, newBuildRoot, normalizeSource, removeBuildCopies, scanStatic } from '../src/bundle.ts';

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

test('glob の ** は区切りをまたぎ * はまたがない', () => {
  assert.equal(globToRegExp('src/**/*.operations.ts').test('src/a/b/todos.operations.ts'), true);
  assert.equal(globToRegExp('src/**/*.operations.ts').test('src/todos.operations.ts'), true);
  assert.equal(globToRegExp('src/*.ts').test('src/a/b.ts'), false);
});

test('ソースマップの source をアプリからの相対にする', () => {
  assert.equal(normalizeSource('turbopack:///[project]/src/db.ts', '/x/app'), 'src/db.ts');
  assert.equal(normalizeSource('file:///x/app/src/permissions.ts', '/x/app'), 'src/permissions.ts');
  assert.equal(
    normalizeSource('[project]/node_modules/.pnpm/next@16.4.5_x/node_modules/next/dist/client/index.js', '/x/app'),
    'node_modules/next/dist/client/index.js',
  );
});

function staticDir(files: Record<string, string>): { root: string; app: string } {
  const root = temporary('atemplate-bundle-test-');
  const app = path.join(root, 'app');
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(root, 'static', name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, body);
  }
  mkdirSync(app, { recursive: true });
  return { root, app };
}

test('サーバーのモジュールと秘密と環境変数の値を見つける', () => {
  const { root, app } = staticDir({
    'chunks/a.js': 'console.log("PRIVATE_ONLY_X");var k="sk_live_abcdefghijkl";var t="supersecretvalue";',
    'chunks/a.js.map': JSON.stringify({ version: 3, sources: ['turbopack:///[project]/src/db.ts', 'turbopack:///[project]/src/ui.tsx'] }),
  });
  writeFileSync(path.join(app, '.env'), 'API_TOKEN=supersecretvalue\nNEXT_PUBLIC_SITE=publicvalue123\n');
  const result = scanStatic(path.join(root, 'static'), app, { ...DEFAULT_RULES, secrets: ['PRIVATE_ONLY_X'] }, app);
  const kinds = result.findings.map((finding) => `${finding.kind}:${finding.what.split(' ')[0]}`).sort();
  assert.deepEqual(kinds, ['env:API_TOKEN', 'pattern:sk_live_[0-9A-Za-z]{10,}', 'secret:PRIVATE_ONLY_X', 'server-module:src/db.ts']);
  assert.equal(result.ok, false);
});

test('入っていなければ通る', () => {
  const { root, app } = staticDir({
    'chunks/a.js': 'console.log("hello")',
    'chunks/a.js.map': JSON.stringify({ version: 3, sections: [{ offset: { line: 0, column: 0 }, map: { sources: ['turbopack:///[project]/src/ui.tsx'] } }] }),
  });
  const result = scanStatic(path.join(root, 'static'), app, DEFAULT_RULES, app);
  assert.equal(result.ok, true);
  assert.equal(result.scanned.sources, 1);
});

test('本番ビルドの写しは removeBuildCopies で消える。ATEMPLATE_KEEP_BUILDS=1 なら残す', () => {
  const kept = newBuildRoot();
  removeBuildCopies({ ATEMPLATE_KEEP_BUILDS: '1' });
  assert.ok(existsSync(kept));
  const other = newBuildRoot();
  removeBuildCopies({});
  assert.ok(!existsSync(kept));
  assert.ok(!existsSync(other));
});
