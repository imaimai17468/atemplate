import { db } from "@/data/db";
import { parseMemberRole } from "@/domain/authz";

/** 権限の判断に要る事実を読む。知らない役割の行は、何もできないメンバーとして扱う。 */
export async function loadProjectContext(projectId: string, userId: string) {
  const project = await db.projects.get(projectId);
  if (project === null) {
    return null;
  }
  const [membership] = await db.memberships.findMany({ where: { projectId, userId } });
  const role = membership === undefined ? null : parseMemberRole(membership.role);
  return {
    project: { ownerId: project.ownerId },
    membership: role === null ? null : { role },
  };
}
