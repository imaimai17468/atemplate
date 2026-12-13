import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { checkIntegrity, checkRoutes, routeKinds, scanShells, scanStaticFiles, type ArkorBundle } from '../src/arkor.ts';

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

function blob(dir: string, text: string, contentType = 'text/html') {
  const sha256 = createHash('sha256').update(text).digest('hex');
  mkdirSync(path.join(dir, 'blobs'), { recursive: true });
  writeFileSync(path.join(dir, 'blobs', sha256), text);
  return { sha256, byteLength: text.length, contentType };
}

function bundle(dir: string, shell: string, js: string): ArkorBundle {
  return {
    v: 3,
    prerenders: [
      { route: '/', response: 'complete', compute: 'static', body: blob(dir, shell) },
      { route: '/', body: blob(dir, `${shell} rsc`) },
      { route: '/projects/[projectId]', response: 'initial', compute: 'resuming', body: blob(dir, '<main>読み込み中</main>') },
    ],
    staticFiles: [{ pathname: '/_next/static/chunks/a.js', blob: blob(dir, js, 'text/javascript') }],
  };
}

const NEEDLES = { canaries: ['ATEMPLATE_CANARY_'], secrets: [], patterns: [/sk_live_[0-9A-Za-z]{10,}/], env: [] };

test('ルートの種類を prerenders から決め、期待と比べる', () => {
  const dir = temporary('atemplate-arkor-');
  const value = bundle(dir, '<h1>ok</h1>', 'console.log(1)');
  assert.deepEqual(Object.fromEntries(routeKinds(value)), { '/': 'static', '/projects/[projectId]': 'partial' });
  assert.deepEqual(checkRoutes(value, { '/': 'static', '/projects/[projectId]': 'partial', '/api/x': 'dynamic' }), []);
  assert.deepEqual(checkRoutes(value, { '/': 'partial' }).map((each) => each.what), ['期待 partial、実際 static']);
});

test('静的シェルと配信ファイル内のカナリアと秘密情報を検出する', () => {
  const dir = temporary('atemplate-arkor-');
  const value = bundle(dir, '<h1>ATEMPLATE_CANARY_x</h1>', 'var k="sk_live_abcdefghijklmn"');
  assert.equal(scanShells(value, dir, NEEDLES).filter((each) => each.kind === 'canary').length, 2);
  assert.deepEqual(scanStaticFiles(value, dir, NEEDLES).map((each) => each.kind), ['pattern']);
});

test('blob が無いかハッシュが違うか、ソースマップを配っていれば落とす', () => {
  const dir = temporary('atemplate-arkor-');
  const value = bundle(dir, '<h1>ok</h1>', 'x');
  assert.deepEqual(checkIntegrity(value, dir), []);
  writeFileSync(path.join(dir, 'blobs', value.staticFiles[0]?.blob.sha256 ?? ''), 'changed');
  const broken: ArkorBundle = {
    ...value,
    staticFiles: [...value.staticFiles, { pathname: '/_next/static/chunks/a.js.map', blob: { sha256: 'f'.repeat(64) } }],
  };
  assert.deepEqual(checkIntegrity(broken, dir).map((each) => each.kind).sort(), ['hash', 'missing-blob', 'source-map']);
});
