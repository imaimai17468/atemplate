import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import ts from 'typescript';

import { applyVariant, FIXTURE_VARIANTS } from '../src/app-model/fixture-variants.ts';
import { type AppExpectation, generateAppModel, propertiesOf, readExpectation } from '../src/app-model/generate.ts';
import { TEMPLATE_VARIANTS } from '../src/app-model/template-variants.ts';
import { tlaString, UnsupportedError } from '../src/app-model/translate.ts';

const DB = `import { boolean, database, table, text } from '@arkorlab/reactive-state/server';
export const db = database(
  {
    teams: table({ ownerId: text() }),
    members: table({ teamId: text(), userId: text(), canEdit: boolean() }),
    notes: table({ teamId: text(), body: text() }),
  },
  { seed: {
    teams: { a: { ownerId: 'ann' } },
    members: { 'a-ben': { teamId: 'a', userId: 'ben', canEdit: true } },
    notes: { n1: { teamId: 'a', body: 'メモ' } },
  } },
);
`;

const PERMISSIONS = `import { forbidden } from '@arkorlab/reactive-state/server';
import { db } from '@/db';
export async function teamAccess(user, teamId) {
  const team = await db.teams.get(teamId);
  if (team === null) forbidden();
  const rows = await db.members.findMany({ where: { teamId, userId: user.id } });
  const member = rows[0];
  const owner = team.ownerId === user.id;
  if (!owner && member === undefined) forbidden();
  return { canEdit: owner || member?.canEdit === true };
}
export async function assertCanEditNote(user, teamId, id) {
  const access = await teamAccess(user, teamId);
  if (!access.canEdit) forbidden();
  const note = await db.notes.get(id);
  if (note === null || note.teamId !== teamId) forbidden();
}
`;

function editor(check: string): string {
  return `import { useReactiveState } from 'framework/react';
import { requireUser } from '@/auth';
import { db } from '@/db';
import { assertCanEditNote, teamAccess } from '@/permissions';
export default async function NoteEditor({ teamId, id }: { teamId: string; id: string }) {
  const user = await requireUser();
  ${check}
  const ref = db.notes.ref(id);
  const [body, setBody] = useReactiveState(ref.body);
  return <input value={body} onChange={(e) => setBody(e.currentTarget.value)} />;
}
`;
}

const EXPECT: AppExpectation = {
  permissions: 'permissions.ts',
  scope: {
    owner: { table: 'teams', user: 'ownerId' },
    member: { table: 'members', user: 'userId', scope: 'teamId' },
    of: { notes: 'teamId' },
  },
  writes: { notes: { helper: 'assertCanEditNote', args: ['teamId', 'id'] } },
};

function app(check: string): string {
  const src = mkdtempSync(path.join(tmpdir(), 'atemplate-formal-app-'));
  mkdirSync(path.join(src, 'components'));
  writeFileSync(path.join(src, 'db.ts'), DB);
  writeFileSync(path.join(src, 'permissions.ts'), PERMISSIONS);
  writeFileSync(path.join(src, 'components', 'note-editor.reactive.tsx'), editor(check));
  return src;
}

test('setter を使うコンポーネントとそのサーバー部を見つけてヘルパーを訳す', () => {
  const model = generateAppModel({ srcDir: app('await assertCanEditNote(user, teamId, id);'), expectation: EXPECT });
  assert.deepEqual(model.covered.map((write) => [write.component, write.table, write.field, write.guards]), [['NoteEditor', 'notes', 'body', ['assertCanEditNote']]]);
  assert.deepEqual(model.users, ['ann', 'ben', 'outsider']);
  assert.match(model.tla, /H_teamAccess\(a_user, a_teamId\) ==/);
  assert.match(model.tla, /G_NoteEditor\(u, p_teamId, p_id\) ==/);
  assert.match(model.tla, /Flip_members_canEdit ==/);
  assert.match(model.tla, /Delete_members ==/);
  // seed の日本語は TLA+ が読める形に置き換える。
  assert.ok(!/[^\x00-\x7f]/.test(model.tla.split('\n').filter((line) => !line.trimStart().startsWith('\\*')).join('\n')));
  assert.match(model.cfg, /INVARIANT WritesFollowRule\nINVARIANT RemovedMemberCannotWrite/);
});

test('訳せない文に出会ったら場所を添えて止まる', () => {
  const src = app('if (user.id === "x") { console.log(user); }');
  assert.throws(() => generateAppModel({ srcDir: src, expectation: EXPECT }), (error: unknown) =>
    error instanceof UnsupportedError && /note-editor\.reactive\.tsx:7:\d+/.test(error.message));
});

test('後で使わない読み取りは権限に関わらないので読み飛ばす', () => {
  const model = generateAppModel({ srcDir: app('const total = await db.notes.count({});\n  await assertCanEditNote(user, teamId, id);'), expectation: EXPECT });
  assert.equal(model.covered.length, 1);
});

test('期待の表に無い表への書き込みは止める', () => {
  const expectation = { ...EXPECT, writes: {} };
  assert.throws(() => generateAppModel({ srcDir: app('await assertCanEditNote(user, teamId, id);'), expectation }), /writes に notes が無い/);
});

test('TLA+ の文字列は ASCII だけにする', () => {
  assert.equal(tlaString('開発'), '"~958b~767a"');
  assert.equal(tlaString('a"b'), '"a\\"b"');
});

test('fixture の壊し方は置き換え元がちょうど 1 回出るときだけ当たる', () => {
  const src = mkdtempSync(path.join(tmpdir(), 'atemplate-formal-variant-'));
  mkdirSync(path.join(src, 'components'));
  const variant = FIXTURE_VARIANTS.find((each) => each.id === 'todo-editor-no-check');
  assert.ok(variant !== undefined);
  writeFileSync(path.join(src, variant.file), 'x\n  await assertCanEditTodo(user, projectId, id);\ny\n');
  assert.equal(applyVariant(src, variant)[variant.file], 'x\ny\n');
  writeFileSync(path.join(src, variant.file), 'x\n');
  assert.throws(() => applyVariant(src, variant), /0 回/);
});

// ---- FVSA: domain の純粋関数と *.authz.ts と 'use server' のサーバー操作 ----

const FVSA_DB = `import { boolean, database, table, text } from '@arkorlab/reactive-state/server';
export const db = database(
  {
    teams: table({ ownerId: text(), memo: text() }),
    members: table({ teamId: text(), userId: text(), canEdit: boolean() }),
    notes: table({ teamId: text(), body: text() }),
  },
  { seed: {
    teams: { a: { ownerId: 'ann', memo: 'x' } },
    members: { 'a-ben': { teamId: 'a', userId: 'ben', canEdit: true } },
    notes: { n1: { teamId: 'a', body: 'y' } },
  } },
);
`;

const FVSA_DOMAIN = `export function teamAccess(actor, team, member) {
  if (team.ownerId === actor.id) {
    return "write";
  }
  if (member === null) return "none";
  return member.canEdit ? "write" : "read";
}
export function canEdit(access) {
  return access === "write";
}
export function canRead(access) {
  return access !== "none";
}
export function canManage(actor, team) {
  return team.ownerId === actor.id;
}
`;

const FVSA_ACCESS = `import { db } from "@/data/db";
export async function loadTeam(teamId, userId) {
  const team = await db.teams.get(teamId);
  if (team === null) {
    return null;
  }
  const [member] = await db.members.findMany({ where: { teamId, userId } });
  return { team: { ownerId: team.ownerId }, member: member === undefined ? null : { canEdit: member.canEdit } };
}
`;

const FVSA_AUTHZ = `import { forbidden } from "@arkorlab/reactive-state/server";
import { loadTeam } from "@/data/access";
import { db } from "@/data/db";
import { canEdit, teamAccess } from "@/domain/rules";
export async function assertCanEditNote(user, teamId, id) {
  const facts = await loadTeam(teamId, user.id);
  if (facts === null || !canEdit(teamAccess(user, facts.team, facts.member))) {
    forbidden();
  }
  const note = await db.notes.get(id);
  if (note === null || note.teamId !== teamId) forbidden();
}
`;

const FVSA_EDITOR = `import { requireUser } from "@arkorlab/reactive-state/server";
import { useReactiveState } from "framework/react";
import { db } from "@/data/db";
import { assertCanEditNote } from "@/features/notes/notes.authz";
export default async function NoteEditor({ teamId, id }: { teamId: string; id: string }) {
  const user = await requireUser();
  await assertCanEditNote(user, teamId, id);
  const [body, setBody] = useReactiveState(db.notes.ref(id).body);
  return <input value={body} onChange={(e) => setBody(e.currentTarget.value)} />;
}
`;

const FVSA_OPERATIONS = `"use server";
import { forbidden, requireUser } from "@arkorlab/reactive-state/server";
import { loadTeam } from "@/data/access";
import { db } from "@/data/db";
import { canEdit, teamAccess } from "@/domain/rules";
async function assertCanEdit(teamId) {
  const user = await requireUser();
  const facts = await loadTeam(teamId, user.id);
  if (facts === null || !canEdit(teamAccess(user, facts.team, facts.member))) forbidden();
}
export async function removeNote(teamId, id) {
  await db.transaction(async () => {
    await assertCanEdit(teamId);
    const note = await db.notes.get(id);
    if (note === null || note.teamId !== teamId) forbidden();
    await db.notes.delete(id);
  });
}
export async function addNote(teamId, body) {
  await assertCanEdit(teamId);
  await db.notes.insert({ teamId, body });
}
`;

const FVSA_EXPECT: AppExpectation = {
  database: 'data/db.ts',
  domain: 'domain/rules.ts',
  scope: {
    owner: { table: 'teams', user: 'ownerId' },
    member: { table: 'members', user: 'userId', scope: 'teamId', flag: 'canEdit' },
    of: { notes: 'teamId', teams: 'id' },
  },
  roles: {
    owner: { read: true, edit: true, manage: true },
    editor: { read: true, edit: true, manage: false },
    reader: { read: true, edit: false, manage: false },
    none: { read: false, edit: false, manage: false },
  },
  decisions: {
    read: 'canRead(teamAccess(actor, project, membership))',
    edit: 'canEdit(teamAccess(actor, project, membership))',
    manage: 'canManage(actor, project)',
  },
  writes: { notes: 'edit', teams: 'manage' },
};

function fvsaApp(files: Readonly<Record<string, string>> = {}): string {
  const src = mkdtempSync(path.join(tmpdir(), 'atemplate-formal-fvsa-'));
  const all: Record<string, string> = {
    'data/db.ts': FVSA_DB,
    'data/access.ts': FVSA_ACCESS,
    'data/notes.operations.ts': FVSA_OPERATIONS,
    'domain/rules.ts': FVSA_DOMAIN,
    'features/notes/notes.authz.ts': FVSA_AUTHZ,
    'features/notes/note-editor.reactive.tsx': FVSA_EDITOR,
    ...files,
  };
  for (const [file, text] of Object.entries(all)) {
    mkdirSync(path.dirname(path.join(src, file)), { recursive: true });
    writeFileSync(path.join(src, file), text);
  }
  return src;
}

test('FVSA: import をたどって domain の純粋関数と事実を読む関数とサーバー操作を訳す', () => {
  const model = generateAppModel({ srcDir: fvsaApp(), expectation: FVSA_EXPECT });
  assert.deepEqual(model.covered.map((write) => [write.component, write.table, write.field, write.guards]), [
    ['NoteEditor', 'notes', 'body', ['assertCanEditNote']],
    ['removeNote', 'notes', '(delete)', ['assertCanEdit']],
    ['addNote', 'notes', '(insert)', ['assertCanEdit']],
  ]);
  assert.deepEqual(model.users, ['ann', 'ben', 'outsider']);
  // 純粋関数は値を返す F_。if と三項演算子を IF に訳す。
  assert.match(model.tla, /F_teamAccess\(a_actor, a_team, a_member\) ==\n {2}\(IF .*THEN "write" ELSE \(IF .*THEN "none" ELSE \(IF \(a_member\)\.canEdit THEN "write" ELSE "read"\)\)\)/);
  // 早い return は Allow になる。const [x] = findMany は先頭の 1 件になる。
  assert.match(model.tla, /H_loadTeam\(a_teamId, a_userId\) ==\n {2}LET v_team_\d+ == Get\(t_teams, a_teamId\) IN IF .* THEN Allow\(Null\) ELSE LET v_member_\d+ == First\(/);
  // 関数の中の requireUser() は呼ぶ側の利用者を受け取る。
  assert.match(model.tla, /H_assertCanEdit\(a_acting, a_teamId\) ==/);
  assert.match(model.tla, /O_removeNote\(u, p_teamId, p_id\) ==\n {2}LET r\d+ == H_assertCanEdit\(u, p_teamId\)/);
  // insert は値の範囲のフィールドで役割を決める。
  assert.match(model.tla, /W_addNote_insert ==\n {2}\\E u \\in Users, p_teamId \\in Ids :\n {4}LET s == p_teamId IN/);
  assert.match(model.tla, /Decision_edit\(u, s\) == F_canEdit\(F_teamAccess\(\[id \|-> u\], Get\(t_teams, s\), MemberRow\(u, s\)\)\)/);
  assert.match(model.tla, /Flip_members_canEdit ==/);
  assert.match(model.cfg, /INVARIANT WritesFollowRule\nINVARIANT RemovedMemberCannotWrite\nINVARIANT OwnerOnlyWrites\nINVARIANT DomainMatchesTable/);
  // 引数の型が同じ形に訳せる呼び出しは 1 つの演算子にまとめる。
  assert.equal(model.tla.match(/^F_teamAccess/gm)?.length, 1);
});

test('FVSA: 訳せない純粋関数の文は場所と形の名前を添えて止まる', () => {
  const domain = FVSA_DOMAIN.replace('export function canEdit(access) {\n  return access === "write";\n}', 'export function canEdit(access) {\n  switch (access) { case "write": return true; }\n  return false;\n}');
  assert.throws(() => generateAppModel({ srcDir: fvsaApp({ 'domain/rules.ts': domain }), expectation: FVSA_EXPECT }), (error: unknown) =>
    error instanceof UnsupportedError && /domain\/rules\.ts:9:\d+: .*\[SwitchStatement\]/.test(error.message));
});

test('FVSA: then の枝で return しない if と let と再帰とアロー関数は断る', () => {
  const cases: [string, RegExp][] = [
    [FVSA_DOMAIN.replace('if (member === null) return "none";', 'if (member === null) { const x = 1; }'), /then の枝で必ず return する/],
    [FVSA_DOMAIN.replace('export function canEdit(access) {\n  return', 'export function canEdit(access) {\n  let ok = true;\n  return'), /let と var は訳さない/],
    [FVSA_DOMAIN.replace('return access === "write";', 'return canEdit(access);'), /再帰する関数は訳さない/],
    [FVSA_DOMAIN.replace('export function canEdit(access) {\n  return access === "write";\n}', 'export const canEdit = (access) => access === "write";'), /canEdit は関数宣言ではない/],
  ];
  for (const [domain, message] of cases) {
    assert.throws(() => generateAppModel({ srcDir: fvsaApp({ 'domain/rules.ts': domain }), expectation: FVSA_EXPECT }), (error: unknown) =>
      error instanceof UnsupportedError && message.test(error.message), String(message));
  }
});

test('FVSA: サーバー操作の最後の文が db への書き込みでなければ断る', () => {
  const operations = FVSA_OPERATIONS.replace('  await db.notes.insert({ teamId, body });\n', '  await db.notes.insert({ teamId, body });\n  console.log(body);\n');
  assert.throws(() => generateAppModel({ srcDir: fvsaApp({ 'data/notes.operations.ts': operations }), expectation: FVSA_EXPECT }), /最後の文は await db/);
});

test('FVSA: roles の役割が 4 つでなければ止める', () => {
  const { none: _none, ...three } = FVSA_EXPECT.roles ?? {};
  assert.throws(() => generateAppModel({ srcDir: fvsaApp(), expectation: { ...FVSA_EXPECT, roles: three as NonNullable<AppExpectation['roles']> } }), /4 つにする/);
});

const REPO = path.join(import.meta.dirname, '..', '..');
const TEMPLATE_SRC = path.join(REPO, 'template', 'src');
const TEMPLATE_EXPECT = readExpectation(path.join(REPO, 'formal', 'app', 'template.expect.json'));

test('雛形: setter とサーバー操作の書き込みをすべて見つける', () => {
  const model = generateAppModel({ srcDir: TEMPLATE_SRC, expectation: TEMPLATE_EXPECT });
  assert.deepEqual(model.covered.map((write) => `${write.component} ${write.table}.${write.field} <- ${write.guards.join(',')}`), [
    'MemberEditor memberships.canEdit <- assertCanManageMembership',
    'ProjectNote projects.note <- assertOwnsProject',
    'TodoEditor todos.title <- assertCanEditTodo',
    'TodoEditor todos.done <- assertCanEditTodo',
    'createTodo todos.(insert) <- assertCanEdit',
    'deleteTodo todos.(delete) <- assertCanEdit',
  ]);
  // verify.json の matrix の利用者 (guest はサインインしないので書き込みを持たない)。
  assert.deepEqual(model.users, ['alice', 'bob', 'carol']);
});

test('雛形: 壊し方はどれも今の雛形にちょうど 1 回当たる', () => {
  for (const variant of TEMPLATE_VARIANTS) {
    const [text] = Object.values(applyVariant(TEMPLATE_SRC, variant));
    assert.ok(text !== undefined, variant.id);
    assert.ok(propertiesOf(TEMPLATE_EXPECT).includes(variant.invariant), variant.id);
  }
});

test('雛形: 期待の roles は oracle のテストの TABLE と同じ', () => {
  const file = path.join(TEMPLATE_SRC, 'domain', 'authz.oracle.test.ts');
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  let table: Record<string, Record<string, boolean>> | null = null;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'TABLE' && node.initializer !== undefined && ts.isObjectLiteralExpression(node.initializer)) {
      table = {};
      for (const role of node.initializer.properties) {
        if (!ts.isPropertyAssignment(role) || !ts.isObjectLiteralExpression(role.initializer)) continue;
        const row: Record<string, boolean> = {};
        for (const cell of role.initializer.properties) {
          if (ts.isPropertyAssignment(cell)) row[cell.name.getText()] = cell.initializer.kind === ts.SyntaxKind.TrueKeyword;
        }
        table[role.name.getText()] = row;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(table !== null, 'authz.oracle.test.ts に TABLE が無い');
  assert.deepEqual(table, TEMPLATE_EXPECT.roles);
});

/** 役割を文字列のフィールドで持つ FVSA のアプリ。manager はメンバーを管理でき、持ち主だけがメモを変える。 */
const ROLE_FILES = {
  'data/db.ts': FVSA_DB.replace('canEdit: boolean()', 'role: text()').replace("canEdit: true", "role: 'writer'"),
  'data/access.ts': FVSA_ACCESS.replace('{ canEdit: member.canEdit }', '{ role: member.role }'),
  'domain/rules.ts': FVSA_DOMAIN.replace('return member.canEdit ? "write" : "read";', 'return member.role === "viewer" ? "read" : "write";'),
};

const ROLE_EXPECT: AppExpectation = {
  ...FVSA_EXPECT,
  scope: { ...FVSA_EXPECT.scope, member: { table: 'members', user: 'userId', scope: 'teamId', role: 'role' } },
  roles: {
    owner: { read: true, edit: true, manage: true },
    writer: { read: true, edit: true, manage: false },
    viewer: { read: true, edit: false, manage: false },
    none: { read: false, edit: false, manage: false },
  },
};

test('FVSA: 役割を文字列のフィールド (role) で持つアプリのモデルを作る', () => {
  const model = generateAppModel({ srcDir: fvsaApp(ROLE_FILES), expectation: ROLE_EXPECT });
  assert.match(model.tla, /ELSE MemberRow\(u, s\)\.role/);
  assert.match(model.tla, /SetRole_members_role ==\n {2}\\E i \\in DOMAIN t_members, r \\in \{"viewer", "writer"\}/);
  assert.match(model.tla, /OwnerOnly == \{"manage"\}/);
  assert.doesNotMatch(model.tla, /Flip_members/);
});

test('FVSA: role の期待の誤りを止める', () => {
  const cases: Array<[AppExpectation, RegExp]> = [
    [{ ...ROLE_EXPECT, scope: { ...ROLE_EXPECT.scope, member: { ...ROLE_EXPECT.scope.member, flag: 'canEdit' } } }, /flag .* か role .* のどちらか/],
    [{ ...ROLE_EXPECT, scope: { ...ROLE_EXPECT.scope, member: { table: 'members', user: 'userId', scope: 'teamId' } } }, /のどちらか/],
    [{ ...ROLE_EXPECT, roles: { owner: ROLE_EXPECT.roles?.owner ?? {}, writer: ROLE_EXPECT.roles?.writer ?? {}, viewer: ROLE_EXPECT.roles?.viewer ?? {} } }, /owner と none と/],
  ];
  for (const [expectation, message] of cases) {
    assert.throws(() => generateAppModel({ srcDir: fvsaApp(ROLE_FILES), expectation }), (error: unknown) => error instanceof UnsupportedError && message.test(error.message), String(message));
  }
  const { writer: _writer, ...withoutWriter } = ROLE_EXPECT.roles ?? {};
  assert.throws(
    () => generateAppModel({ srcDir: fvsaApp(ROLE_FILES), expectation: { ...ROLE_EXPECT, roles: { ...withoutWriter, editor: withoutWriter.viewer ?? {} } } }),
    /seed の members\.a-ben の role \(writer\) が roles に無い/,
  );
});

const CREATE_TEAM = `"use server";
import { requireUser } from "@arkorlab/reactive-state/server";
import { db } from "@/data/db";
export async function createTeam(memo) {
  await db.transaction(async () => {
    const user = await requireUser();
    await db.teams.insert({ ownerId: OWNER, memo });
  });
}
`;

test('FVSA: 範囲の根の表への insert は、作った人が持ち主になることを確かめる', () => {
  const model = generateAppModel({ srcDir: fvsaApp({ 'data/teams.operations.ts': CREATE_TEAM.replace('OWNER', 'user.id') }), expectation: FVSA_EXPECT });
  assert.match(model.tla, /W_createTeam_insert ==[\s\S]*?role \|-> "owner", action \|-> "\(create\)",\n {16}rule \|-> \(\(\[id \|-> u\]\)\.id\) = u,/);
  const other = generateAppModel({ srcDir: fvsaApp({ 'data/teams.operations.ts': CREATE_TEAM.replace('OWNER', '"ann"') }), expectation: FVSA_EXPECT });
  assert.match(other.tla, /rule \|-> \("ann"\) = u,/);
  assert.throws(
    () => generateAppModel({ srcDir: fvsaApp({ 'data/teams.operations.ts': CREATE_TEAM.replace('ownerId: OWNER, ', '') }), expectation: FVSA_EXPECT }),
    /createTeam の insert に持ち主のフィールド ownerId が無い/,
  );
});

test('FVSA: writes の "表.フィールド" は表の行いより優先する', () => {
  const model = generateAppModel({ srcDir: fvsaApp(), expectation: { ...FVSA_EXPECT, writes: { ...FVSA_EXPECT.writes, 'notes.body': 'manage' } } });
  assert.match(model.tla, /Action_notes_body == "manage"/);
  assert.match(model.tla, /W_NoteEditor_body_1 ==[\s\S]*?action \|-> Action_notes_body/);
  assert.match(model.tla, /W_removeNote_delete ==[\s\S]*?action \|-> Action_notes,/);
  assert.throws(() => generateAppModel({ srcDir: fvsaApp(), expectation: { ...FVSA_EXPECT, writes: { ...FVSA_EXPECT.writes, 'notes.body': 'fly' } } }), /writes\.notes\.body は roles の行いの名前/);
});
