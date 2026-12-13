import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import ts from 'typescript';

import { EXPRS_VARIANTS } from '../src/app-model/exprs-variants.ts';
import { applyVariant, FIXTURE_VARIANTS } from '../src/app-model/fixture-variants.ts';
import { type AppExpectation, generateAppModel, propertiesOf, readExpectation } from '../src/app-model/generate.ts';
import { TEMPLATE_VARIANTS } from '../src/app-model/template-variants.ts';
import { tlaString, UnsupportedError } from '../src/app-model/translate.ts';

/** テストで作った一時ディレクトリ。終わったら消す。 */
const made: string[] = [];
function temporary(prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  made.push(dir);
  return dir;
}
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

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
  const src = temporary('atemplate-formal-app-');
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
  const src = temporary('atemplate-formal-variant-');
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
  const src = temporary('atemplate-formal-fvsa-');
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
  // insert は値の範囲のフィールドで役割を決める。範囲は権限の確認の答えの val で受け取る。
  assert.match(model.tla, /O_addNote\(u, p_teamId\) ==\n {2}LET r\d+ == H_assertCanEdit\(u, p_teamId\) IN IF ~r\d+\.ok THEN Deny ELSE Allow\(\[scope \|-> p_teamId\]\)/);
  assert.match(model.tla, /W_addNote_insert ==\n {2}\\E u \\in Users, p_teamId \\in Ids :\n {4}LET s == O_addNote\(u, p_teamId\)\.val\.scope IN/);
  // update と delete は書き込む行の id の集まりを val で受け取る。
  assert.match(model.tla, /THEN Deny ELSE Allow\(\[rids \|-> \{p_id\}\]\)/);
  assert.match(model.tla, /W_removeNote_delete ==[\s\S]*?\\E rid \\in O_removeNote\(u, p_teamId, p_id\)\.val\.rids :/);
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
    [FVSA_DOMAIN.replace('if (member === null) return "none";', 'if (member === null) { const x = 1; }'), /then の枝で必ず return か throw する/],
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
  assert.throws(() => generateAppModel({ srcDir: fvsaApp({ 'data/notes.operations.ts': operations }), expectation: FVSA_EXPECT }), /最後の文は書き込みにする/);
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
  assert.match(model.tla, /O_createTeam\(u\) ==\n {2}Allow\(\[owner \|-> \(\[id \|-> u\]\)\.id\]\)/);
  assert.match(model.tla, /W_createTeam_insert ==[\s\S]*?role \|-> "owner", action \|-> "\(create\)",\n {16}rule \|-> \(O_createTeam\(u\)\.val\.owner\) = u,/);
  const other = generateAppModel({ srcDir: fvsaApp({ 'data/teams.operations.ts': CREATE_TEAM.replace('OWNER', '"ann"') }), expectation: FVSA_EXPECT });
  assert.match(other.tla, /Allow\(\[owner \|-> "ann"\]\)/);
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

// ---- 実アプリで生成器が止まった形 (formal/app/exprs) ----

const EXPRS_SRC = path.join(REPO, 'formal', 'app', 'exprs', 'src');
const EXPRS_EXPECT = readExpectation(path.join(REPO, 'formal', 'app', 'exprs.expect.json'));

/** exprs のアプリのファイルの一部を置き換えた中身。置き換え元はちょうど 1 回出る。 */
function exprsOverride(file: string, from: string, to: string): Record<string, string> {
  const text = readFileSync(path.join(EXPRS_SRC, file), 'utf8');
  assert.equal(text.split(from).length - 1, 1, from);
  return { [file]: text.replace(from, to) };
}

test('exprs: find と ?? と includes を訳し、for と Promise.all(map) の中の書き込みを行ごとの書き込みにする', () => {
  const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT });
  assert.deepEqual(model.covered.map((write) => `${write.component} ${write.table}.${write.field} <- ${write.guards.join(',')}`), [
    'changeMemberRole memberships.(update) <- loadProjectContext',
    'createTask tasks.(insert) <- assertCanEdit',
    'deleteTask comments.(delete) <- assertCanEdit',
    'deleteTask tasks.(delete) <- assertCanEdit',
    'clearComments comments.(delete) <- assertCanEdit',
  ]);
  // find は条件を満たす最初の要素。?? は左が Null なら右。
  assert.match(model.tla, /F_parseMemberRole\(a_value\) ==\n {2}\(LET n\d+ == \(LET xs\d+ == <<"admin", "editor", "viewer">> p\d+\(x\d+\) == \(\(x\d+\) = \(a_value\)\) IN IF \\E i\d+ \\in DOMAIN xs\d+ : p\d+\(xs\d+\[i\d+\]\) THEN xs\d+\[CHOOSE i\d+ \\in DOMAIN xs\d+ : p\d+\(xs\d+\[i\d+\]\) \/\\ \\A j\d+ \\in DOMAIN xs\d+ : j\d+ < i\d+ => ~p\d+\(xs\d+\[j\d+\]\)\] ELSE Null\) IN IF n\d+ = Null THEN Null ELSE n\d+\)/);
  assert.match(model.tla, /F_canEdit\(a_role\) ==\n {2}\(LET xs\d+ == <<"owner", "admin", "editor">> IN \\E i\d+ \\in DOMAIN xs\d+ : xs\d+\[i\d+\] = a_role\)/);
  // 大小の比べは int どうしで訳す。.length は集合の大きさ。
  assert.match(model.tla, /F_canManageMembers\(a_role\) ==\n {2}\(\(F_rank\(a_role\)\) > \(F_rank\("editor"\)\)\)/);
  assert.match(model.tla, /O_clearComments\(u, p_projectId, p_taskId\) ==[\s\S]*?IF \(\(Cardinality\(v_tasks_\d+\)\) = \(0\)\) THEN Deny/);
  // const [a, b] = await Promise.all([...]) は要素を順に待つのと同じ。
  assert.match(model.tla, /H_loadProjectContext\(a_projectId, a_userId\) ==\n {2}LET v_project_\d+ == Get\(t_projects, a_projectId\) IN LET v_memberships_\d+ == \{t_memberships\[j\] : j \\in \{k \\in DOMAIN t_memberships : t_memberships\[k\]\.projectId = a_projectId \/\\ t_memberships\[k\]\.userId = a_userId\}\} IN IF/);
  // 純粋関数の throw は Thrown。呼ぶ側の文で確かめて Deny にする。
  assert.match(model.tla, /^CONSTANT Null, Thrown$/m);
  assert.match(model.cfg, /^CONSTANT Thrown = Thrown$/m);
  assert.match(model.tla, /F_assertEditable\(a_role\) ==\n {2}\(IF ~\(F_canEdit\(a_role\)\) THEN Thrown ELSE Null\)/);
  assert.match(model.tla, /LET (t\d+) == F_assertEditable\(F_projectRole\([^\n]*\) IN IF \1 = Thrown THEN Deny ELSE Allow\(Null\)/);
  // for の中の delete は、権限の確認の後で読んだ行のどれでも消せる書き込みになる。
  assert.match(model.tla, /O_deleteTask_1\(u, p_projectId, p_id\) ==[\s\S]*?LET v_comments_\d+ == \{t_comments\[j\] : j \\in \{k \\in DOMAIN t_comments : t_comments\[k\]\.taskId = p_id\}\} IN Allow\(\[rids \|-> \{\(x\d+\)\.id : x\d+ \\in v_comments_\d+\}\]\)/);
  assert.match(model.tla, /W_deleteTask_delete_1 ==[\s\S]*?\\E rid \\in O_deleteTask_1\(u, p_projectId, p_id\)\.val\.rids :\n {9}\/\\ rid \\in DOMAIN t_comments/);
  assert.match(model.tla, /O_clearComments\(u, p_projectId, p_taskId\) ==[\s\S]*?Allow\(\[rids \|-> \{\(x\d+\)\.id : x\d+ \\in v_comments_\d+\}\]\)/);
  assert.match(model.tla, /\\\* data\/tasks\.operations\.ts:55 clearComments が comments に delete する \(map で comment ごとに\)/);
  assert.match(model.tla, /W_deleteTask_delete_2 ==[\s\S]*?\\E rid \\in O_deleteTask_2\(u, p_projectId, p_id\)\.val\.rids :\n {9}\/\\ rid \\in DOMAIN t_tasks/);
  // FormData の値は権限の判定に使わないので訳さない。その値で throw する入力の検査は対象外にして記録する。
  assert.doesNotMatch(model.tla, /[pa]_form/);
  assert.deepEqual(model.abstracted.map((line) => line.replace(/: if .*\(/, ' (')), [
    'data/members.operations.ts:21:5 (条件を訳せないので throw しないとみなす)',
    'data/tasks.operations.ts:23:5 (条件を訳せないので throw しないとみなす)',
  ]);
  assert.match(model.tla, /\\\* 検証の対象外にした文 \(入力の検査\):\n\\\* {3}data\/members\.operations\.ts:21:5: if \(role === null\)/);
});

test('exprs: 壊し方はどれも今のアプリにちょうど 1 回当たり、モデルを作れる', () => {
  for (const variant of EXPRS_VARIANTS) {
    const overrides = applyVariant(EXPRS_SRC, variant);
    assert.ok(propertiesOf(EXPRS_EXPECT).includes(variant.invariant), variant.id);
    const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides, only: [variant.invariant] });
    assert.match(model.cfg, new RegExp(`INVARIANT ${variant.invariant}`), variant.id);
  }
});

test('exprs: throw の条件は訳せる部分だけを Deny にし、訳せない部分は対象外にする', () => {
  const overrides = exprsOverride('data/tasks.operations.ts', 'if (title.length === 0 || title.length > 200) {', 'if (title.length === 0 || projectId === "p2") {');
  const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides });
  assert.match(model.tla, /O_createTask\(u, p_projectId\) ==\n {2}LET r\d+ == H_assertCanEdit\(u, p_projectId\) IN IF ~r\d+\.ok THEN Deny ELSE IF \(\(\(p_projectId\) = \("p2"\)\)\) THEN Deny ELSE Allow/);
  assert.ok(model.abstracted.some((line) => line.startsWith('data/tasks.operations.ts:23:5') && line.endsWith('(条件の訳せない部分では throw しないとみなす)')));
});

test('exprs: 訳せない式から作った値を権限の判定に使うと、使った場所と元の式を添えて止まる', () => {
  const overrides = exprsOverride(
    'data/tasks.operations.ts',
    'export async function createTask(projectId: string, form: FormData): Promise<void> {\n  await db.transaction(async () => {\n',
    'export async function createTask(form: FormData): Promise<void> {\n  await db.transaction(async () => {\n    const projectId = form.get("projectId");\n',
  );
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides }), (error: unknown) =>
    error instanceof UnsupportedError
    && /data\/tasks\.operations\.ts:21:25: projectId を権限の判定に使っているが、この値は訳せない式から作られている。/.test(error.message)
    && /サーバー操作の引数で受け取る/.test(error.message)
    && /元の式: .*data\/tasks\.operations\.ts:20:23: 訳せない式。.*\[CallExpression\]: form\.get\("projectId"\)/.test(error.message));
});

test('exprs: forbidden() の条件が訳せなければ、対象外にせず場所を添えて止まる', () => {
  const overrides = exprsOverride('data/tasks.operations.ts', 'if (task === null || !belongsTo(task, projectId)) {', 'if (task === null || task.title.length === 0) {');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides }), (error: unknown) =>
    error instanceof UnsupportedError && /data\/tasks\.operations\.ts:\d+:\d+: 文字列の length は訳さない .*\[PropertyAccessExpression\]: task\.title\.length/.test(error.message));
});

test('exprs: Promise.all の配列の literal の書き込みはそれぞれ書き込みにする。await の無い map や forEach の中の書き込みは、書ける形を添えて止まる', () => {
  const parallel = exprsOverride(
    'data/tasks.operations.ts',
    '    for (const comment of comments) {\n      await db.comments.delete(comment.id);\n    }\n    await db.tasks.delete(id);\n',
    '    await Promise.all([db.tasks.delete(id), comments.map(async (comment) => {\n      await db.comments.delete(comment.id);\n    })]);\n',
  );
  const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: parallel });
  assert.deepEqual(model.covered.filter((write) => write.component === 'deleteTask').map((write) => `${write.line} ${write.table}.${write.field}`), ['39 tasks.(delete)', '40 comments.(delete)']);
  assert.match(model.tla, /O_deleteTask_2\(u, p_projectId, p_id\) ==[\s\S]*?Allow\(\[rids \|-> \{\(x\d+\)\.id : x\d+ \\in v_comments_\d+\}\]\)/);
  for (const shape of ['comments.map((comment) => db.comments.delete(comment.id));', 'comments.forEach(async (comment) => {\n      await db.comments.delete(comment.id);\n    });']) {
    const overrides = exprsOverride('data/tasks.operations.ts', '    await Promise.all(comments.map((comment) => db.comments.delete(comment.id)));\n', `    ${shape}\n    await db.tasks.delete(taskId);\n`);
    assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides }), (error: unknown) =>
      error instanceof UnsupportedError && /data\/tasks\.operations\.ts:\d+:\d+: 書き込みは .*await Promise\.all\(行\.map\(\(x\) => db\.<表>\.update\/delete\(x\.id \.\.\.\)\)\).*\[CallExpression\]: db\.comments\.delete\(comment\.id\)/.test(error.message), shape);
  }
  const mixed = exprsOverride('data/tasks.operations.ts', 'await Promise.all(comments.map((comment) => db.comments.delete(comment.id)));', 'await Promise.all([assertCanEdit(projectId), db.tasks.delete(taskId)]);');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: mixed }), (error: unknown) =>
    error instanceof UnsupportedError && /Promise\.all の中に書き込みと書き込みでないものを混ぜない.*\[CallExpression\]: assertCanEdit\(projectId\)/.test(error.message));
  const insert = exprsOverride('data/tasks.operations.ts', 'comments.map((comment) => db.comments.delete(comment.id))', 'comments.map((comment) => db.comments.insert({ projectId, taskId, body: comment.body }))');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: insert }), (error: unknown) =>
    error instanceof UnsupportedError && /map の中の insert は訳さない/.test(error.message));
});

test('exprs: Promise.all の要素は結ばなくても権限の確認として訳す。[x] は findMany の先頭。答えの配列を名前で受けたら訳さない値にする', () => {
  const nested = exprsOverride(
    'data/access.ts',
    '  const [project, memberships] = await Promise.all([\n    db.projects.get(projectId),\n    db.memberships.findMany({ where: { projectId, userId } }),\n  ]);\n  if (project === null) {\n    return null;\n  }\n  const membership = memberships[0];\n',
    '  const [project, [membership]] = await Promise.all([\n    db.projects.get(projectId),\n    db.memberships.findMany({ where: { projectId, userId } }),\n  ]);\n  if (project === null) {\n    return null;\n  }\n',
  );
  const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: nested });
  assert.match(model.tla, /LET v_membership_\d+ == First\(\{t_memberships\[j\]/);
  const unbound = exprsOverride('data/tasks.operations.ts', '    await assertCanEdit(projectId);\n    const tasks =', '    const [, tasks] = await Promise.all([assertCanEdit(projectId), db.tasks.findMany({ where: { id: taskId, projectId } })]);\n    const unused =');
  const withGuard = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: { ...unbound } });
  assert.match(withGuard.tla, /O_clearComments\(u, p_projectId, p_taskId\) ==\n {2}LET r\d+ == H_assertCanEdit\(u, p_projectId\) IN IF ~r\d+\.ok THEN Deny ELSE LET v_tasks_\d+ ==/);
  const whole = exprsOverride('data/access.ts', 'const [project, memberships] = await Promise.all([', 'const both = await Promise.all([');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: whole }), (error: unknown) =>
    error instanceof UnsupportedError && /project を権限の判定に使っているが/.test(error.message) === false && /Promise\.all の答えの配列は訳さない|知らない名前/.test(error.message));
  const mapped = exprsOverride('data/access.ts', '  const [project, memberships] = await Promise.all([\n    db.projects.get(projectId),\n    db.memberships.findMany({ where: { projectId, userId } }),\n  ]);', '  const [project, memberships] = await Promise.all([projectId].map((id) => db.projects.get(id)));');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: mapped }), (error: unknown) =>
    error instanceof UnsupportedError && /data\/access\.ts:\d+:\d+: 権限の確認で Promise\.all を使うときは配列の literal を渡す/.test(error.message));
});

test('exprs: throw しうる純粋関数を式の中で呼ぶと止まる。引数を訳せなければ throw しないとみなして記録する', () => {
  const nested = exprsOverride('data/tasks.operations.ts', '  assertEditable(projectRole(user, context.project, context.membership));', '  if (assertEditable(projectRole(user, context.project, context.membership)) === null) {\n    forbidden();\n  }');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: nested }), (error: unknown) =>
    error instanceof UnsupportedError && /data\/tasks\.operations\.ts:\d+:\d+: assertEditable は throw しうる。throw しうる純粋関数は文の頭で呼ぶ/.test(error.message));
  const opaqueArg = exprsOverride('data/members.operations.ts', '    const role = parseMemberRole(form.get("role"));', '    assertEditable(parseMemberRole(form.get("role")));\n    const role = parseMemberRole(form.get("role"));');
  const withImport = (opaqueArg['data/members.operations.ts'] as string).replace('import { belongsTo,', 'import { assertEditable, belongsTo,');
  const model = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: { 'data/members.operations.ts': withImport } });
  assert.ok(model.abstracted.some((line) => line.startsWith('data/members.operations.ts:20:5: assertEditable(parseMemberRole(form.get("role")))') && line.endsWith('(訳せない式の中の、throw しうる関数の呼び出しは throw しないとみなす)')), model.abstracted.join('\n'));
  // 純粋関数の中の const と return でも Thrown を返す。async の return でも確かめる。
  const chained = exprsOverride('domain/authz.ts', 'export function canManageMembers(role: Role | null): boolean {\n  return rank(role) > rank("editor");\n}', 'export function editableRole(role: Role | null): Role | null {\n  assertEditable(role);\n  const checked = role;\n  return checked;\n}\n\nexport function canManageMembers(role: Role | null): boolean {\n  return rank(role) > rank("editor");\n}');
  const viaReturn = exprsOverride('data/tasks.operations.ts', '  assertEditable(projectRole(user, context.project, context.membership));', '  return editableRole(projectRole(user, context.project, context.membership));');
  const returned = generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: { ...chained, ...viaReturn, 'data/tasks.operations.ts': (viaReturn['data/tasks.operations.ts'] as string).replace('import { assertEditable,', 'import { assertEditable, editableRole,') } });
  assert.match(returned.tla, /F_editableRole\(a_role\) ==\n {2}\(LET (t\d+) == F_assertEditable\(a_role\) IN IF \1 = Thrown THEN Thrown ELSE \(LET v_checked_\d+ == a_role IN v_checked_\d+\)\)/);
  assert.match(returned.tla, /LET (t\d+) == F_editableRole\(F_projectRole\([^\n]*\) IN IF \1 = Thrown THEN Deny ELSE Allow\(\1\)/);
});

test('exprs: 大小の比べは数どうしだけ訳し、文字列の比べと文字列の length は止まる', () => {
  const strings = exprsOverride('domain/authz.ts', 'return rank(role) > rank("editor");', 'return role > "editor";');
  assert.throws(() => generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: strings }), (error: unknown) =>
    error instanceof UnsupportedError && /domain\/authz\.ts:\d+:\d+: 大小の比べと \+ - は数どうしだけ訳す .*今は value と value.*\[BinaryExpression\]: role > "editor"/.test(error.message));
  const arithmetic = exprsOverride('domain/authz.ts', 'return rank(role) > rank("editor");', 'return rank(role) - 1 >= rank("editor");');
  assert.match(generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: arithmetic }).tla, /\(\(\(\(F_rank\(a_role\)\) - \(1\)\)\) >= \(F_rank\("editor"\)\)\)/);
  const listLength = exprsOverride('domain/authz.ts', 'return rank(role) > rank("editor");', 'return rank(role) > MEMBER_ROLES.length - 1;');
  assert.match(generateAppModel({ srcDir: EXPRS_SRC, expectation: EXPRS_EXPECT, overrides: listLength }).tla, /\(\(F_rank\(a_role\)\) > \(\(\(Cardinality\(DOMAIN <<"admin", "editor", "viewer">>\)\) - \(1\)\)\)\)/);
});
