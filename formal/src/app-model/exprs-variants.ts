/**
 * 生成器の訳し方を確かめる小さなアプリ (formal/app/exprs/src) を壊した版。
 * このアプリは、実アプリで生成器が止まった形を持つ。
 * - FormData の読み取りと入力の検査 (createTask と changeMemberRole)。権限の判定に使わないので対象外にする。
 * - MEMBER_ROLES.find(...) ?? null (parseMemberRole)。メンバーの行の役割を読むので訳す。
 * - for...of の中の書き込み (deleteTask がタスクのコメントを消す)。行ごとの書き込みとして訳す。
 * - Promise.all(rows.map(...)) の中の書き込み (clearComments)。for と同じく行ごとの書き込みとして訳す。
 * - const [a, b] = await Promise.all([...]) (loadProjectContext)。要素を順に待つのと同じに訳す。
 * - 純粋関数の中の throw (assertEditable)。値 Thrown にして、呼ぶ側で Deny にする。
 * - .length と大小の比べ (clearComments の tasks.length、canManageMembers の rank)。int の式に訳す。
 * 壊した版はどれも、その形のそばの権限の判定を壊す。生成したモデルで性質が破れることを run.ts が確かめる。
 */
import type { FixtureVariant } from './fixture-variants.ts';

export const EXPRS_VARIANTS: readonly FixtureVariant[] = [
  {
    id: 'form-create-task-no-check',
    description: 'createTask が入力の検査だけをして権限を確かめない。入力の検査を対象外にしても、閲覧者や部外者がタスクを作れることが見つかる。',
    file: 'data/tasks.operations.ts',
    replacements: [['    await assertCanEdit(projectId);\n    const raw = form.get("title");', '    const raw = form.get("title");']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'find-role-not-equal',
    description: 'parseMemberRole の find の条件が === ではなく !==。閲覧者の行が admin と読まれ、閲覧者がタスクを消せてメンバーの役割を変えられる。',
    file: 'domain/authz.ts',
    replacements: [['MEMBER_ROLES.find((role) => role === value) ?? null', 'MEMBER_ROLES.find((role) => role !== value) ?? null']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'loop-delete-all-comments',
    description: 'deleteTask が消すコメントを where で絞らない。p1 の持ち主が p2 のタスクのコメントまで消せる。',
    file: 'data/tasks.operations.ts',
    replacements: [['await db.comments.findMany({ where: { taskId: id } })', 'await db.comments.findMany()']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'map-delete-all-comments',
    description: 'clearComments が消すコメントを where で絞らない。Promise.all(map) の書き込みでも、p1 の持ち主が p2 のコメントまで消せることが見つかる。',
    file: 'data/tasks.operations.ts',
    replacements: [['await db.comments.findMany({ where: { taskId } })', 'await db.comments.findMany()']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'promise-all-membership-any-user',
    description: 'loadProjectContext が Promise.all の中でメンバーの行を利用者で絞らない。部外者が同じプロジェクトのほかのメンバーの役割で書ける。',
    file: 'data/access.ts',
    replacements: [['db.memberships.findMany({ where: { projectId, userId } })', 'db.memberships.findMany({ where: { projectId } })']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'throw-only-without-role',
    description: '純粋関数 assertEditable が役割の無いときだけ throw する。閲覧者がタスクを作れて消せる。',
    file: 'domain/authz.ts',
    replacements: [['  if (!canEdit(role)) {\n    throw', '  if (role === null) {\n    throw']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'rank-editor-manages-members',
    description: 'canManageMembers の比べが > ではなく >=。編集者がメンバーの役割を変えられる。',
    file: 'domain/authz.ts',
    replacements: [['return rank(role) > rank("editor");', 'return rank(role) >= rank("editor");']],
    invariant: 'WritesFollowRule',
  },
  {
    id: 'length-off-by-one',
    description: 'clearComments のタスクの確かめが tasks.length === 0 ではなく tasks.length > 1。ほかのプロジェクトのタスクのコメントを消せる。',
    file: 'data/tasks.operations.ts',
    replacements: [['if (tasks.length === 0) {', 'if (tasks.length > 1) {']],
    invariant: 'WritesFollowRule',
  },
];
