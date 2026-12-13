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

export function canManageMembers(role: Role | null): boolean {
  return ["owner", "admin"].some((each) => each === role);
}

export function belongsTo(row: { readonly projectId: string }, projectId: string): boolean {
  return row.projectId === projectId;
}
