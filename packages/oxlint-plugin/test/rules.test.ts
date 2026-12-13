import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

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

const PLUGIN = path.resolve(import.meta.dirname, '..', 'src', 'index.ts');
const OXLINT = path.resolve(import.meta.dirname, '..', 'node_modules', '.bin', 'oxlint');

interface Diagnostic {
  readonly code: string;
  readonly message: string;
  readonly filename: string;
}

/** files をアプリの形に置いて oxlint をかけ、atemplate のルールの結果だけを返す。 */
function lint(rule: string, files: Record<string, string>, options?: unknown): Diagnostic[] {
  const root = temporary('atemplate-oxlint-');
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  const config = { plugins: [], jsPlugins: [PLUGIN], rules: { [`atemplate/${rule}`]: options === undefined ? 'error' : ['error', options] } };
  writeFileSync(path.join(root, '.oxlintrc.json'), JSON.stringify(config));
  const result = spawnSync(OXLINT, ['-c', '.oxlintrc.json', '--format', 'json', 'src'], { cwd: root, encoding: 'utf8' });
  if (result.stdout.trim() === '') throw new Error(`oxlint が何も出さなかった: ${result.stderr}`);
  const parsed = JSON.parse(result.stdout) as { diagnostics: Diagnostic[] };
  return parsed.diagnostics.filter((each) => each.code.includes('atemplate'));
}

const codes = (diagnostics: readonly Diagnostic[]): string[] => diagnostics.map((each) => `${path.basename(each.filename)}`).sort();

test('core-no-io: domain の React と data と時計を落とし、純粋関数は通す', () => {
  const found = lint('core-no-io', {
    'src/domain/bad.ts': "import { useState } from 'react';\nimport { db } from '@/data/db';\nexport const now = () => Date.now();\n",
    'src/domain/good.ts': "import type { User } from '@/data/db';\nexport const can = (user: { id: string }) => user.id === 'a';\n",
    'src/features/x/ok.ts': "import { useState } from 'react';\nexport const y = useState;\n",
  });
  assert.deepEqual(codes(found), ['bad.ts', 'bad.ts', 'bad.ts']);
  assert.match(found[0]?.message ?? '', /Core/);
});

const OPERATION_GOOD = `'use server';
import { requireUser, forbidden } from '@arkorlab/reactive-state/server';
import { db } from '@/data/db';
export async function rename(id: string, title: string) {
  await db.transaction(async () => {
    const user = await requireUser();
    if (user.id === 'x') forbidden();
    await db.todos.update(id, { title });
  });
}
`;

test('operation-transaction: transaction の外の権限チェックと書き込みを落とす', () => {
  const bad = OPERATION_GOOD.replace(
    '  await db.transaction(async () => {\n    const user = await requireUser();\n    if (user.id === \'x\') forbidden();\n    await db.todos.update(id, { title });\n  });',
    "  const user = await requireUser();\n  if (user.id === 'x') forbidden();\n  await db.todos.update(id, { title });",
  );
  assert.equal(lint('operation-transaction', { 'src/data/good.ts': OPERATION_GOOD }).length, 0);
  const found = lint('operation-transaction', { 'src/data/bad.ts': bad });
  assert.equal(found.length, 3);
  assert.match(found.map((each) => each.message).join('\n'), /db\.update の書き込み/);
  assert.equal(lint('operation-transaction', { 'src/data/plain.ts': bad.replace("'use server';\n", '') }).length, 0);
  assert.equal(lint('operation-transaction', { 'src/data/todos.operations.ts': bad.replace("'use server';\n", '') }).length, 3);
});

const EDITOR = (check: string): string => `import { requireUser } from '@arkorlab/reactive-state/server';
import { useReactiveState } from 'framework/react';
import { db } from '@/data/db';
import { assertOwnsProject, requireProjectAccess } from '@/features/settings/settings.authz';

export default async function ProjectNote({ projectId }: { projectId: string }) {
  const user = await requireUser();
  ${check}
  const project = db.projects.ref(projectId);
  const [note, setNote] = useReactiveState(project.note);
  const [memo, setMemo] = useReactiveState('');
  return <textarea value={note} onChange={(event) => setNote(event.currentTarget.value)} />;
}
`;

test('setter-write-check: 読み取り権限しか確認しない setter を検出する', () => {
  assert.equal(lint('setter-write-check', { 'src/features/settings/note.reactive.tsx': EDITOR('await assertOwnsProject(user, projectId);') }).length, 0);
  const found = lint('setter-write-check', { 'src/features/settings/note.reactive.tsx': EDITOR('await requireProjectAccess(user, projectId);') });
  assert.equal(found.length, 1);
  assert.match(found[0]?.message ?? '', /setNote/);
  // 名前で判定するので、どの名前がチェックとみなされるかをメッセージで示す。
  assert.match(found[0]?.message ?? '', /assert\(Can\(Edit\|Write/);
  const conditional = EDITOR('const access = await requireProjectAccess(user, projectId);\n  if (!access.canEdit) forbidden();');
  assert.equal(lint('setter-write-check', { 'src/features/settings/note.reactive.tsx': conditional }).length, 0);
  assert.equal(
    lint('setter-write-check', { 'src/features/settings/note.reactive.tsx': EDITOR('await mustEdit(user, projectId);') }, { writeGuards: '^mustEdit$' }).length,
    0,
  );
});

test('client-imports-server: クライアントのファイルからのサーバーのモジュールを落とす。型だけなら通す', () => {
  const found = lint('client-imports-server', {
    'src/shared/ui/bad.tsx': "'use client';\nimport { db } from '@/data/db';\nexport const x = db;\n",
    'src/shared/ui/type.tsx': "'use client';\nimport type { Db } from '@/data/db';\nexport type X = Db;\n",
    'src/shared/ui/server.tsx': "import { db } from '@/data/db';\nexport const x = db;\n",
  });
  assert.deepEqual(codes(found), ['bad.tsx']);
});

test("no-session-in-use-cache: 'use cache' の中のセッションを落とす", () => {
  const found = lint('no-session-in-use-cache', {
    'src/app/bad.ts': "import { cookies } from 'next/headers';\nexport async function f() {\n  'use cache';\n  return (await cookies()).get('a');\n}\n",
    'src/app/file.ts': "'use cache';\nimport { currentUser } from '@arkorlab/reactive-state/server';\nexport async function g() { return currentUser(); }\n",
    'src/app/good.ts': "import { cookies } from 'next/headers';\nexport async function h(id: string) {\n  'use cache';\n  return id;\n}\nexport async function k() { return cookies(); }\n",
  });
  assert.deepEqual(codes(found), ['bad.ts', 'file.ts']);
});

test('one-root-per-page: ページの 2 つ目の root を落とす', () => {
  const found = lint('one-root-per-page', {
    'src/app/projects/page.tsx':
      "import A from '@/features/a/a.reactive';\nimport B from '@/features/b/b.reactive';\nexport default function P() { return <><A /><B /></>; }\n",
    'src/app/good/page.tsx': "import View from './view.reactive';\nexport default function P() { return <View />; }\n",
  });
  assert.deepEqual(codes(found), ['page.tsx']);
  assert.match(found[0]?.message ?? '', /HTTP\/1\.1/);
});
