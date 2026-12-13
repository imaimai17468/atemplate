import assert from 'node:assert/strict';
import { test } from 'node:test';

import { codeFiles } from '../src/quick.ts';

test('生成物だけが変わったときは lint とテストに何も渡さない', () => {
  const files = ['.reactive/routes.ts', 'src/app/api/reactive-state/[...path]/route.ts', '.reactive/manifest.json'];
  assert.deepEqual(codeFiles(files), { code: ['.reactive/routes.ts', 'src/app/api/reactive-state/[...path]/route.ts'], written: [] });
});

test('手で書いたコードは lint とテストに渡す', () => {
  const files = ['src/features/tasks/board.reactive.tsx', '.reactive/routes.ts', 'atemplate/bin/sync.mjs', 'README.md'];
  assert.deepEqual(codeFiles(files).written, ['src/features/tasks/board.reactive.tsx']);
});
