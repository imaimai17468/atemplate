/**
 * 生成器の訳し方を確かめる小さなアプリ (formal/app/exprs/src) を壊した版。
 * このアプリは、実アプリで生成器が止まった 3 つの形を持つ。
 * - FormData の読み取りと入力の検査 (createTask と changeMemberRole)。権限の判定に使わないので対象外にする。
 * - MEMBER_ROLES.find(...) ?? null (parseMemberRole)。メンバーの行の役割を読むので訳す。
 * - for...of の中の書き込み (deleteTask がタスクのコメントを消す)。行ごとの書き込みとして訳す。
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
];
