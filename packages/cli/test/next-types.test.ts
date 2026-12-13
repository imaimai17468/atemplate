import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { missingImports, typecheck } from '../src/next-types.ts';

const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc');

const validator = (prefix: string, routes: readonly string[]): string =>
  routes.map((route, index) => `const handler${index} = {} as typeof import("${prefix}src/app/${route}.js");\nvoid handler${index};\n`).join('');

/** ページを 2 つ持っていたアプリから 1 つを消し、Next.js の型だけが消したページを参照している状態を作る。 */
function appWithDeletedRoute(): string {
  const app = mkdtempSync(path.join(tmpdir(), 'atemplate-next-types-'));
  const write = (file: string, text: string): void => {
    mkdirSync(path.dirname(path.join(app, file)), { recursive: true });
    writeFileSync(path.join(app, file), text);
  };
  write('tsconfig.json', JSON.stringify({
    compilerOptions: { module: 'esnext', moduleResolution: 'bundler', strict: true, noEmit: true, types: [], skipLibCheck: true },
    include: ['src/**/*.ts', '.next/types/**/*.ts', '.next/dev/types/**/*.ts'],
  }));
  write('src/app/page.ts', 'export default function Page(): string {\n  return "home";\n}\n');
  write('.next/types/validator.ts', validator('../../', ['page', 'tasks/page']));
  write('.next/dev/types/validator.ts', validator('../../../', ['page']));
  // アプリの node_modules/.bin/tsgo の代わりに tsc を置く。
  write('node_modules/.bin/tsgo', `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(tsc)} -p . "$@"\n`);
  chmodSync(path.join(app, 'node_modules/.bin/tsgo'), 0o755);
  return app;
}

test('消えたルートを import する validator.ts だけを古いと判定する', (t) => {
  const app = appWithDeletedRoute();
  t.after(() => rmSync(app, { recursive: true, force: true }));
  assert.deepEqual(missingImports(path.join(app, '.next/types/validator.ts')), ['../../src/app/tasks/page.js']);
  assert.deepEqual(missingImports(path.join(app, '.next/dev/types/validator.ts')), []);
});

test('古い Next.js の型が残っていると tsgo は失敗し、atemplate typecheck は消してから通す', (t) => {
  const app = appWithDeletedRoute();
  t.after(() => rmSync(app, { recursive: true, force: true }));

  const before = spawnSync(path.join(app, 'node_modules/.bin/tsgo'), ['--noEmit'], { cwd: app, encoding: 'utf8' });
  assert.notEqual(before.status, 0);
  assert.match(before.stdout, /\.next\/types\/validator\.ts.*TS2307/);

  const result = typecheck(app);
  assert.equal(result.ok, true, result.output);
  assert.deepEqual(result.removed, ['.next/types']);
  assert.equal(existsSync(path.join(app, '.next/types')), false);
  // 古くない型は残し、ページの型の検査を続ける。
  assert.equal(existsSync(path.join(app, '.next/dev/types/validator.ts')), true);
});

test('古い型を消しても、ソースの型の誤りは失敗にする', (t) => {
  const app = appWithDeletedRoute();
  t.after(() => rmSync(app, { recursive: true, force: true }));
  writeFileSync(path.join(app, 'src/app/broken.ts'), 'export const count: number = "1";\n');
  const result = typecheck(app);
  assert.equal(result.ok, false);
  assert.match(result.output, /broken\.ts.*TS2322/);
});
