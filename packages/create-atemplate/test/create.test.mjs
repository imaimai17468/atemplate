import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { checkManagedList, copyTemplate } from '../index.mjs';
import { SKILL_DIRS, contentHash, copyTree, installSkills, readCatalogs, rewriteCatalog } from '../../../template/atemplate/bin/sync.mjs';

/** テストで作った一時ディレクトリ。テストが失敗しても、ファイルの終わりに消す。 */
const made = [];
function temporary(prefix) {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

const REPO = path.resolve(import.meta.dirname, '..', '..', '..');

test('テンプレートを生成し、ref と管理ファイルのハッシュを記録する', () => {
  const dir = path.join(temporary('create-atemplate-'), 'My App');
  const manifest = copyTemplate(REPO, dir, 'abc123');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'atemplate', 'stack.json'), 'utf8')).atemplate.ref, 'abc123');
  assert.equal(JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')).name, 'my-app');
  assert.ok(readFileSync(path.join(dir, '.gitignore'), 'utf8').includes('/atemplate/vendor/'));
  assert.deepEqual(Object.keys(manifest.files).sort(), JSON.parse(readFileSync(path.join(REPO, 'template', 'atemplate', 'managed.json'), 'utf8')).files.sort());
});

test('空でないディレクトリには生成しない', () => {
  const dir = temporary('create-atemplate-');
  writeFileSync(path.join(dir, 'x'), '');
  assert.throws(() => copyTemplate(REPO, dir, 'abc'), /空でない/);
});

test('pnpm-workspace.yaml の catalog を読んでバージョンに書き換える', () => {
  const catalogs = readCatalogs(`packages:\n  - packages/*\n\ncatalog:\n  react: 19.3.1\n  '@types/node': 24.19.2 # 注\ncatalogs:\n  typescript-api:\n    typescript: 7.1.0-beta\n`);
  assert.deepEqual(catalogs, { default: { react: '19.3.1', '@types/node': '24.19.2' }, 'typescript-api': { typescript: '7.1.0-beta' } });
  const manifest = rewriteCatalog(
    { dependencies: { typescript: 'catalog:typescript-api' }, peerDependencies: { react: 'catalog:' }, devDependencies: { x: '1' }, scripts: {} },
    catalogs,
  );
  assert.deepEqual(manifest, { dependencies: { typescript: '7.1.0-beta' }, peerDependencies: { react: '19.3.1' } });
  assert.throws(() => rewriteCatalog({ dependencies: { y: 'catalog:' } }, catalogs), /catalog default に y が無い/);
});

test('内容のハッシュはファイルの並びと内容で決まる', () => {
  const dir = temporary('atemplate-hash-');
  mkdirSync(path.join(dir, 'src'));
  writeFileSync(path.join(dir, 'src', 'a.ts'), 'a');
  const first = contentHash(dir);
  writeFileSync(path.join(dir, '.atemplate-source.json'), '{}');
  assert.equal(contentHash(dir), first);
  writeFileSync(path.join(dir, 'src', 'a.ts'), 'b');
  assert.notEqual(contentHash(dir), first);
});

test('テンプレートの形式検証の期待は formal/ のものと同じ', () => {
  assert.equal(
    readFileSync(path.join(REPO, 'template', '.atemplate', 'formal.expect.json'), 'utf8'),
    readFileSync(path.join(REPO, 'formal', 'app', 'template.expect.json'), 'utf8'),
  );
});

function pstackSource() {
  const dir = temporary('atemplate-pstack-');
  for (const name of ['poteto-mode', 'tdd']) {
    mkdirSync(path.join(dir, name), { recursive: true });
    writeFileSync(path.join(dir, name, 'SKILL.md'), `---\nname: ${name}\n---\n`);
  }
  mkdirSync(path.join(dir, 'tdd', 'scripts', 'test'), { recursive: true });
  writeFileSync(path.join(dir, 'tdd', 'scripts', 'test', 'run.sh'), 'echo');
  mkdirSync(path.join(dir, 'not-a-skill'));
  return dir;
}

test('pstack のスキルを Claude Code と Codex の配置先に配置し、Git の管理対象外にする', () => {
  const source = pstackSource();
  const app = temporary('atemplate-app-');
  const skipped = installSkills(source, app, { source: 'pstack', ref: 'r1', version: '1.0.0' });
  assert.deepEqual(skipped, []);
  for (const dir of SKILL_DIRS) {
    assert.deepEqual(readdirSync(path.join(app, dir)).sort(), ['poteto-mode', 'tdd']);
    assert.equal(readFileSync(path.join(app, dir, 'tdd', '.gitignore'), 'utf8'), '*\n');
    assert.ok(existsSync(path.join(app, dir, 'tdd', 'scripts', 'test', 'run.sh')));
    assert.deepEqual(JSON.parse(readFileSync(path.join(app, dir, 'poteto-mode', '.atemplate-source.json'), 'utf8')), { source: 'pstack', ref: 'r1', version: '1.0.0' });
  }
});

test('利用者が置いた同じ名前のスキルには触れない', () => {
  const source = pstackSource();
  const app = temporary('atemplate-app-');
  mkdirSync(path.join(app, '.claude', 'skills', 'tdd'), { recursive: true });
  writeFileSync(path.join(app, '.claude', 'skills', 'tdd', 'SKILL.md'), 'mine');
  const skipped = installSkills(source, app, { source: 'pstack', ref: 'r1', version: '1.0.0' });
  assert.deepEqual(skipped, ['.claude/skills/tdd']);
  assert.equal(readFileSync(path.join(app, '.claude', 'skills', 'tdd', 'SKILL.md'), 'utf8'), 'mine');
  assert.ok(existsSync(path.join(app, '.agents', 'skills', 'tdd', '.atemplate-source.json')));
});

test('ref が変わったら再配置し、上流で削除されたスキルを削除する', () => {
  const source = pstackSource();
  const app = temporary('atemplate-app-');
  mkdirSync(path.join(app, '.claude', 'skills', 'mine'), { recursive: true });
  installSkills(source, app, { source: 'pstack', ref: 'r1', version: '1.0.0' });
  rmSync(path.join(source, 'tdd'), { recursive: true });
  writeFileSync(path.join(source, 'poteto-mode', 'SKILL.md'), 'v2');
  installSkills(source, app, { source: 'pstack', ref: 'r2', version: '2.0.0' });
  assert.deepEqual(readdirSync(path.join(app, '.claude', 'skills')).sort(), ['mine', 'poteto-mode']);
  assert.equal(readFileSync(path.join(app, '.claude', 'skills', 'poteto-mode', 'SKILL.md'), 'utf8'), 'v2');
});

test('テンプレートは pstack のバージョンとコミットを固定している', () => {
  const stack = JSON.parse(readFileSync(path.join(REPO, 'template', 'atemplate', 'stack.json'), 'utf8'));
  assert.equal(stack.pstack.repo, 'backnotprop/pstack');
  assert.match(stack.pstack.ref, /^[0-9a-f]{40}$/);
  assert.match(stack.pstack.contentHash, /^sha256:[0-9a-f]{64}$/);
});

test('テンプレートの利用者所有でないファイルはすべて managed.json に記載されている', () => {
  assert.deepEqual(checkManagedList(path.join(REPO, 'template')), { unlisted: [], missing: [] });
});

test('managed.json の記載漏れと、存在しないファイルの記載を検出する', () => {
  const dir = temporary('atemplate-managed-');
  mkdirSync(path.join(dir, 'atemplate', 'rules'), { recursive: true });
  mkdirSync(path.join(dir, 'src'), { recursive: true });
  writeFileSync(path.join(dir, 'atemplate', 'managed.json'), JSON.stringify({ files: ['atemplate/rules/a.md', 'gone.config.ts'] }));
  writeFileSync(path.join(dir, 'atemplate', 'rules', 'a.md'), '');
  writeFileSync(path.join(dir, 'atemplate', 'rules', 'b.md'), '');
  writeFileSync(path.join(dir, 'src', 'page.tsx'), '');
  writeFileSync(path.join(dir, 'package.json'), '{}');
  assert.deepEqual(checkManagedList(dir), { unlisted: ['atemplate/rules/b.md'], missing: ['gone.config.ts'] });
});

test('写す元が node_modules や test の下にあっても、除く名前は写す元からの相対パスで見る', () => {
  // ビルド環境によっては一時ディレクトリが node_modules の下にある。そこから写しても中身を残す。
  const from = path.join(temporary('sync-copy-'), 'node_modules', 'test', 'formal');
  mkdirSync(path.join(from, 'models'), { recursive: true });
  mkdirSync(path.join(from, 'node_modules', 'dep'), { recursive: true });
  mkdirSync(path.join(from, 'test'), { recursive: true });
  writeFileSync(path.join(from, 'models', 'A.tla'), 'a');
  writeFileSync(path.join(from, 'node_modules', 'dep', 'index.js'), 'x');
  writeFileSync(path.join(from, 'test', 'a.test.ts'), 't');
  const to = path.join(temporary('sync-copy-to-'), 'formal');
  copyTree(from, to, ['node_modules', 'test']);
  assert.equal(readFileSync(path.join(to, 'models', 'A.tla'), 'utf8'), 'a');
  assert.equal(existsSync(path.join(to, 'node_modules')), false);
  assert.equal(existsSync(path.join(to, 'test')), false);
});
