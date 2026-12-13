"use server";

import { forbidden, requireUser } from "@arkorlab/reactive-state/server";

import { loadProjectContext } from "@/data/access";
import { db } from "@/data/db";
import { belongsTo, canManageMembers, parseMemberRole, projectRole } from "@/domain/authz";

export async function changeMemberRole(projectId: string, id: string, form: FormData): Promise<void> {
  await db.transaction(async () => {
    const user = await requireUser();
    const context = await loadProjectContext(projectId, user.id);
    if (context === null || !canManageMembers(projectRole(user, context.project, context.membership))) {
      forbidden();
    }
    const membership = await db.memberships.get(id);
    if (membership === null || !belongsTo(membership, projectId)) {
      forbidden();
    }
    const role = parseMemberRole(form.get("role"));
    if (role === null) {
      throw new RangeError("role は admin、editor、viewer のどれかにする");
    }
    await db.memberships.update(id, { role });
  });
}
