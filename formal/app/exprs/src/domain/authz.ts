export const MEMBER_ROLES = ["admin", "editor", "viewer"] as const;

export type MemberRole = (typeof MEMBER_ROLES)[number];

export type Role = "owner" | MemberRole;

/** フォームやデータベースから来た値を役割にする。役割でなければ null。 */
export function parseMemberRole(value: unknown): MemberRole | null {
  return MEMBER_ROLES.find((role) => role === value) ?? null;
}

export function projectRole(
  actor: { readonly id: string },
  project: { readonly ownerId: string },
  membership: { readonly role: MemberRole } | null,
): Role | null {
  if (project.ownerId === actor.id) {
    return "owner";
  }
  return membership === null ? null : membership.role;
}

export function canEdit(role: Role | null): boolean {
  return ["owner", "admin", "editor"].includes(role);
}

/** 役割の強さ。強いほどできることが多い。 */
export function rank(role: Role | null): number {
  if (role === "owner") {
    return 4;
  }
  if (role === "admin") {
    return 3;
  }
  if (role === "editor") {
    return 2;
  }
  return role === "viewer" ? 1 : 0;
}

export function canManageMembers(role: Role | null): boolean {
  return rank(role) > rank("editor");
}

/** 編集できない役割なら例外を投げる。 */
export function assertEditable(role: Role | null): void {
  if (!canEdit(role)) {
    throw new Error("この役割では編集できない");
  }
}

export function belongsTo(row: { readonly projectId: string }, projectId: string): boolean {
  return row.projectId === projectId;
}
