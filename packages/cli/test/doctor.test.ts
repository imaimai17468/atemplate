import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { SUPPORT } from '@atemplate/verify';

import { doctor, failed, type DoctorReport } from '../src/doctor.ts';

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

function write(file: string, content: unknown): void {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
}

interface Fixture {
  readonly app: string;
  readonly home: string;
}

function fixture(packages: Record<string, string>, extra: (app: string, home: string) => void = () => {}): Fixture {
  const root = temporary('atemplate-doctor-');
  const app = path.join(root, 'app');
  const home = path.join(root, 'home');
  write(path.join(app, 'package.json'), { name: 'app', scripts: { dev: 'reactive dev' } });
  mkdirSync(path.join(app, 'src', 'app'), { recursive: true });
  for (const [name, version] of Object.entries(packages)) {
    write(path.join(app, 'node_modules', name, 'package.json'), { name, version });
  }
  const pstack = path.join(home, '.claude', 'plugins', 'cache', 'cursor-plugins', 'pstack', '0.15.51');
  write(path.join(pstack, 'skills', 'poteto-mode', 'SKILL.md'), '---\nname: poteto-mode\n---\n');
  write(path.join(pstack, '.cursor-plugin', 'plugin.json'), { name: 'pstack', version: '0.15.51' });
  extra(app, home);
  return { app, home };
}

const GOOD = {
  next: '16.4.5',
  react: '19.3.1',
  '@arkorlab/reactive-state': '0.1.0',
};

function statusOf(report: DoctorReport, id: string): string | undefined {
  return report.checks.find((check) => check.id === id)?.status;
}

test('対応している組み合わせは通る', () => {
  const { app, home } = fixture(GOOD, (dir) => {
    write(path.join(dir, '.atemplate', 'config.json'), { reactiveStateRef: '68a038d84d5bd34d53fa02a7b06cdea454b86cee' });
  });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(failed(report), false, JSON.stringify(report.checks, null, 2));
  assert.equal(
    report.docs.reactiveState?.base,
    'https://raw.githubusercontent.com/arkorlab/reactive-state/68a038d84d5bd34d53fa02a7b06cdea454b86cee/docs/',
  );
  assert.equal(report.pstack?.version, '0.15.51');
});

test('Node.js 24.14 では止まる', () => {
  const { app, home } = fixture(GOOD);
  const report = doctor({ app, home, nodeVersion: '24.14.9' });
  assert.equal(statusOf(report, 'node'), 'fail');
  assert.equal(failed(report), true);
});

test('Next.js 15 と React 19.2 では止まる', () => {
  const { app, home } = fixture({ ...GOOD, next: '15.5.0', react: '19.2.0' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'next'), 'fail');
  assert.equal(statusOf(report, 'react'), 'fail');
});

test('検証していない Next.js 16 のバージョンは警告にとどめる', () => {
  const { app, home } = fixture({ ...GOOD, next: '16.4.6' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'next'), 'warn');
});

test('コミットがわからない reactive-state は main を読み警告する', () => {
  const { app, home } = fixture(GOOD);
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'reactive-state'), 'warn');
  assert.equal(report.docs.reactiveState?.ref, 'main');
});

test('pages ディレクトリと pageExtensions と cacheComponents false と webpack を失敗にする', () => {
  const { app, home } = fixture(GOOD, (dir) => {
    mkdirSync(path.join(dir, 'src', 'pages'), { recursive: true });
    write(path.join(dir, 'next.config.ts'), "export default { pageExtensions: ['page.tsx'], cacheComponents: false };");
    write(path.join(dir, 'package.json'), { scripts: { dev: 'next dev --webpack' } });
  });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  for (const id of ['app-router', 'page-extensions', 'cache-components', 'turbopack']) {
    assert.equal(statusOf(report, id), 'fail', id);
  }
});

test('Upwind のバージョンが揃っていなければ失敗にする', () => {
  const { app, home } = fixture({ ...GOOD, upwind: '0.4.0', '@stayingupwind/adapter': '0.3.0' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'upwind'), 'fail');
});

test('Upwind 0.4.0 のアダプタと Next.js 16.5 の組み合わせを失敗にする', () => {
  const { app, home } = fixture({ ...GOOD, next: '16.5.0', upwind: '0.4.0', '@stayingupwind/adapter': '0.4.0' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'upwind-next'), 'fail');
  assert.equal(report.docs.upwind?.ref, 'main');
  assert.match(report.docs.upwind?.note ?? '', /Next release/);
});

test('Upwind 0.5.0 はタグのドキュメントを読み、Next release の印が 0.5.0 に入っていると知らせる', () => {
  const { app, home } = fixture({ ...GOOD, upwind: '0.5.0', '@stayingupwind/adapter': '0.5.0' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(report.docs.upwind?.base, 'https://raw.githubusercontent.com/arkorlab/upwind/v0.5.0/web-site/src/content/docs/');
  assert.match(report.docs.upwind?.note ?? '', /0\.5\.0 に入っている/);
});

test('Upwind 0.5.0 のアダプタは Next.js 16.5 との組み合わせを失敗にしない', () => {
  const { app, home } = fixture({ ...GOOD, next: '16.5.1', upwind: '0.5.0', '@stayingupwind/adapter': '0.5.0' });
  const report = doctor({ app, home, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'upwind-next'), undefined);
  assert.equal(statusOf(report, 'upwind'), 'ok');
});

test('pstack が無ければ失敗にしてインストール方法を出力する', () => {
  const root = temporary('atemplate-doctor-');
  const { app } = fixture(GOOD);
  const report = doctor({ app, home: root, nodeVersion: '24.15.0' });
  const check = report.checks.find((each) => each.id === 'pstack');
  assert.equal(check?.status, 'fail');
  assert.match(check?.fix ?? '', /npx skills add backnotprop\/pstack/);
});

test('package.json の無いディレクトリでは失敗にする', () => {
  const root = temporary('atemplate-doctor-');
  const report = doctor({ app: root, home: root, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'package'), 'fail');
});

test('管理ファイルが変更されていれば警告し、無ければ失敗にする。vendor のバージョンも確認する', async () => {
  const { createHash } = await import('node:crypto');
  const { app, home } = fixture(GOOD, (dir) => {
    write(path.join(dir, 'next.config.ts'), 'export default {};');
    const hash = createHash('sha256').update('export default {};').digest('hex');
    write(path.join(dir, 'atemplate', 'manifest.json'), { atemplateRef: 'abc', files: { 'next.config.ts': hash } });
    write(path.join(dir, 'atemplate', 'stack.json'), { reactiveState: { ref: '68a038d84d5bd34d53fa02a7b06cdea454b86cee' } });
    write(path.join(dir, 'atemplate', 'vendor', 'reactive-state', '.atemplate-source.json'), { ref: '68a038d84d5bd34d53fa02a7b06cdea454b86cee' });
  });
  assert.equal(statusOf(doctor({ app, home, nodeVersion: '24.15.0' }), 'managed'), 'ok');
  assert.equal(statusOf(doctor({ app, home, nodeVersion: '24.15.0' }), 'reactive-state'), 'ok');
  writeFileSync(path.join(app, 'next.config.ts'), 'export default { x: 1 };');
  assert.equal(statusOf(doctor({ app, home, nodeVersion: '24.15.0' }), 'managed'), 'warn');
  write(path.join(app, 'atemplate', 'vendor', 'reactive-state', '.atemplate-source.json'), { ref: 'old' });
  assert.equal(statusOf(doctor({ app, home, nodeVersion: '24.15.0' }), 'vendor'), 'fail');
});

const PSTACK_REF = 'c1a4e9f5775f9230341c4863b8cbf2be90d668d8';

function placePstack(app: string, dirs: readonly string[], ref = PSTACK_REF): void {
  write(path.join(app, 'atemplate', 'stack.json'), { pstack: { ref: PSTACK_REF, version: '0.15.51' } });
  for (const dir of dirs) {
    write(path.join(app, dir, 'poteto-mode', 'SKILL.md'), '---\nname: poteto-mode\n---\n');
    write(path.join(app, dir, 'poteto-mode', '.atemplate-source.json'), { source: 'pstack', ref, version: '0.15.51' });
  }
}

test('アプリに置いた pstack を見る。外に pstack が無くても通る', () => {
  const root = temporary('atemplate-doctor-');
  const { app } = fixture(GOOD, (dir) => placePstack(dir, ['.claude/skills', '.agents/skills']));
  const report = doctor({ app, home: root, nodeVersion: '24.15.0' });
  assert.equal(statusOf(report, 'pstack'), 'ok');
  assert.equal(report.pstack?.version, '0.15.51');
  assert.equal(report.pstack?.path, path.join(app, '.claude', 'skills', 'poteto-mode', 'SKILL.md'));
});

test('アプリの pstack が stack.json の ref でなければ失敗にして pnpm install を勧める', () => {
  const root = temporary('atemplate-doctor-');
  const { app } = fixture(GOOD, (dir) => {
    placePstack(dir, ['.claude/skills']);
    placePstack(dir, ['.agents/skills'], 'old');
  });
  const check = doctor({ app, home: root, nodeVersion: '24.15.0' }).checks.find((each) => each.id === 'pstack');
  assert.equal(check?.status, 'fail');
  assert.match(check?.message ?? '', /\.agents\/skills/);
  assert.match(check?.fix ?? '', /pnpm install/);
});

test('アプリの外にバージョンの異なる pstack があれば警告する', () => {
  const { app, home } = fixture(GOOD, (dir, homeDir) => {
    placePstack(dir, ['.claude/skills', '.agents/skills']);
    write(path.join(homeDir, '.claude', 'plugins', 'cache', 'cursor-plugins', 'pstack', '0.15.51', '.cursor-plugin', 'plugin.json'), { name: 'pstack', version: '0.15.40' });
  });
  const check = doctor({ app, home, nodeVersion: '24.15.0' }).checks.find((each) => each.id === 'pstack');
  assert.equal(check?.status, 'warn');
  assert.match(check?.message ?? '', /0\.15\.40/);
});

test('テンプレートの pstack のバージョンは対応表の検証済みバージョンと同じ', () => {
  const stack = JSON.parse(readFileSync(path.join(import.meta.dirname, '..', '..', '..', 'template', 'atemplate', 'stack.json'), 'utf8')) as { pstack: { version: string } };
  assert.equal(stack.pstack.version, SUPPORT.pstack.tested);
});

test('pre-push フックが無効なら警告し、有効なら ok にする', async () => {
  const { execFileSync } = await import('node:child_process');
  const { app, home } = fixture(GOOD, (dir) => {
    write(path.join(dir, 'atemplate', 'hooks', 'pre-push'), '#!/bin/sh\n');
  });
  execFileSync('git', ['init', '-q'], { cwd: app });
  execFileSync('git', ['config', 'core.hooksPath', '.githooks'], { cwd: app });
  const warned = doctor({ app, home, nodeVersion: '24.15.0' }).checks.find((each) => each.id === 'hooks');
  assert.equal(warned?.status, 'warn');
  assert.match(warned?.fix ?? '', /git config core\.hooksPath atemplate\/hooks/);
  execFileSync('git', ['config', 'core.hooksPath', 'atemplate/hooks'], { cwd: app });
  assert.equal(statusOf(doctor({ app, home, nodeVersion: '24.15.0' }), 'hooks'), 'ok');
});
