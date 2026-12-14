import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { templateAt, upgrade } from '../src/upgrade.ts';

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

function write(file: string, text: string): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
}

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@l', ...args], { cwd, encoding: 'utf8' }).trim();
}

/** atemplate のリポジトリの代わり。雛形を 2 つのコミットで持つ。 */
function repo(): { dir: string; v1: string; v2: string } {
  const dir = temporary('atemplate-upgrade-repo-');
  git(dir, 'init', '-q');
  const t = (file: string, text: string): void => write(path.join(dir, 'template', file), text);
  t('atemplate/managed.json', JSON.stringify({ files: ['next.config.ts', 'oxlint.config.ts', 'atemplate/stack.json'] }));
  t('atemplate/stack.json', JSON.stringify({ atemplate: { ref: '__ATEMPLATE_REF__' }, reactiveState: { ref: 'old' } }, null, 2));
  t('next.config.ts', 'a\nb\nc\n');
  t('oxlint.config.ts', 'x\ny\nz\n');
  t('package.json', JSON.stringify({ scripts: { lint: 'vp lint' }, dependencies: { next: '16.4.5' }, devDependencies: { oxlint: '1.97.0' } }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'v1');
  const v1 = git(dir, 'rev-parse', 'HEAD');
  t('atemplate/stack.json', JSON.stringify({ atemplate: { ref: '__ATEMPLATE_REF__' }, reactiveState: { ref: 'new' } }, null, 2));
  t('next.config.ts', 'a\nb\nc\nd\n');
  t('oxlint.config.ts', 'x\nY2\nz\n');
  t('vite.config.ts', 'v\n');
  t('atemplate/managed.json', JSON.stringify({ files: ['next.config.ts', 'oxlint.config.ts', 'atemplate/stack.json', 'vite.config.ts'] }));
  t('package.json', JSON.stringify({ scripts: { lint: 'vp lint', fmt: 'vp fmt' }, dependencies: { next: '16.5.0' }, devDependencies: { oxlint: '1.98.0' } }));
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'v2');
  return { dir, v1, v2: git(dir, 'rev-parse', 'HEAD') };
}

function app(source: string, ref: string): string {
  const dir = temporary('atemplate-upgrade-app-');
  const archive = execFileSync('git', ['archive', '--format=tar', ref, 'template'], { cwd: source });
  writeFileSync(path.join(dir, 't.tar'), archive);
  execFileSync('tar', ['-xf', 't.tar'], { cwd: dir });
  execFileSync('sh', ['-c', 'cp -R template/. . && rm -rf template t.tar'], { cwd: dir });
  const stack = JSON.parse(readFileSync(path.join(dir, 'atemplate', 'stack.json'), 'utf8')) as { atemplate: { ref: string } };
  stack.atemplate.ref = ref;
  writeFileSync(path.join(dir, 'atemplate', 'stack.json'), `${JSON.stringify(stack, null, 2)}\n`);
  writeFileSync(path.join(dir, 'atemplate', 'manifest.json'), JSON.stringify({ atemplateRef: ref, files: {} }));
  return dir;
}

test('変更されていない管理ファイルは更新し、変更されたものはマージし、package.json は変更されたキーを残す', async () => {
  const { dir, v1, v2 } = repo();
  const target = app(dir, v1);
  writeFileSync(path.join(target, 'next.config.ts'), 'A\nb\nc\n');
  const pkg = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')) as { devDependencies: Record<string, string> };
  pkg.devDependencies.oxlint = '1.97.1';
  writeFileSync(path.join(target, 'package.json'), JSON.stringify(pkg));

  const report = await upgrade({ app: target, to: v2, local: dir });
  const result = Object.fromEntries(report.files.map((each) => [each.file, each.result]));
  assert.deepEqual(result, { 'next.config.ts': 'merged', 'oxlint.config.ts': 'updated', 'atemplate/stack.json': 'updated', 'vite.config.ts': 'added' });
  assert.equal(readFileSync(path.join(target, 'next.config.ts'), 'utf8'), 'A\nb\nc\nd\n');
  assert.equal((JSON.parse(readFileSync(path.join(target, 'atemplate', 'stack.json'), 'utf8')) as { atemplate: { ref: string } }).atemplate.ref, v2);
  const after = JSON.parse(readFileSync(path.join(target, 'package.json'), 'utf8')) as { dependencies: Record<string, string>; devDependencies: Record<string, string>; scripts: Record<string, string> };
  assert.equal(after.dependencies.next, '16.5.0');
  assert.equal(after.devDependencies.oxlint, '1.97.1');
  assert.equal(after.scripts.fmt, 'vp fmt');
  assert.ok(report.packages.some((each) => each.key === 'devDependencies.oxlint' && each.result === 'kept'));
  assert.equal((JSON.parse(readFileSync(path.join(target, 'atemplate', 'manifest.json'), 'utf8')) as { atemplateRef: string }).atemplateRef, v2);
});

test('同じ行が変更されていれば競合としてマーカーを残す', async () => {
  const { dir, v1, v2 } = repo();
  const target = app(dir, v1);
  writeFileSync(path.join(target, 'oxlint.config.ts'), 'x\nMINE\nz\n');
  const report = await upgrade({ app: target, to: v2, local: dir });
  assert.equal(report.files.find((each) => each.file === 'oxlint.config.ts')?.result, 'conflict');
  assert.match(readFileSync(path.join(target, 'oxlint.config.ts'), 'utf8'), /<<<<<<< アプリ[\s\S]*MINE[\s\S]*Y2[\s\S]*>>>>>>> 新しいテンプレート/);
});

test('基準のコミットが GitHub に無いときは、--local を指定するよう案内する', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => new Response('Not Found', { status: 404 });
  try {
    await assert.rejects(templateAt('0'.repeat(40)), /HTTP 404。--local で生成したアプリなら.*--local <dir> で指定する/);
  } finally {
    globalThis.fetch = original;
  }
});
