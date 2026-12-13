"use server";

import { forbidden, requireUser } from "@arkorlab/reactive-state/server";

import { loadProjectContext } from "@/data/access";
import { db } from "@/data/db";
import { assertEditable, belongsTo, projectRole } from "@/domain/authz";

async function assertCanEdit(projectId: string): Promise<void> {
  const user = await requireUser();
  const context = await loadProjectContext(projectId, user.id);
  if (context === null) {
    forbidden();
  }
  assertEditable(projectRole(user, context.project, context.membership));
}

export async function createTask(projectId: string, form: FormData): Promise<void> {
  await db.transaction(async () => {
    await assertCanEdit(projectId);
    const raw = form.get("title");
    const title = typeof raw === "string" ? raw.trim() : "";
    if (title.length === 0 || title.length > 200) {
      throw new RangeError("title は 1 から 200 文字にする");
    }
    await db.tasks.insert({ projectId, title });
  });
}

/** タスクとそのコメントを消す。 */
export async function deleteTask(projectId: string, id: string): Promise<void> {
  await db.transaction(async () => {
    await assertCanEdit(projectId);
    const task = await db.tasks.get(id);
    if (task === null || !belongsTo(task, projectId)) {
      forbidden();
    }
    const comments = await db.comments.findMany({ where: { taskId: id } });
    for (const comment of comments) {
      await db.comments.delete(comment.id);
    }
    await db.tasks.delete(id);
  });
}

/** タスクのコメントをすべて消す。 */
export async function clearComments(projectId: string, taskId: string): Promise<void> {
  await db.transaction(async () => {
    await assertCanEdit(projectId);
    const tasks = await db.tasks.findMany({ where: { id: taskId, projectId } });
    if (tasks.length === 0) {
      forbidden();
    }
    const comments = await db.comments.findMany({ where: { taskId } });
    await Promise.all(comments.map((comment) => db.comments.delete(comment.id)));
  });
}
