import {
  boolean,
  database,
  table,
  text,
} from "@arkorlab/reactive-state/server";

/**
 * テーブルの宣言（Shell）。権限の判断はここに書かず domain/authz.ts に置く。
 * seed の note はカナリア。持ち主にしか届かないことを atemplate verify で確かめる。
 */
export const db = database(
  {
    projects: table({
      ownerId: text({ maxLength: 64 }),
      title: text({ maxLength: 100 }),
      note: text({ maxLength: 500 }),
    }),
    memberships: table(
      {
        projectId: text({ maxLength: 64 }),
        userId: text({ maxLength: 64 }),
        canEdit: boolean(),
      },
      { unique: [["projectId", "userId"]] }
    ),
    todos: table({
      projectId: text({ maxLength: 64 }),
      title: text({ maxLength: 200 }),
      done: boolean(),
    }),
  },
  {
    seed: {
      projects: {
        p1: {
          ownerId: "alice",
          title: "開発",
          note: "ATEMPLATE_CANARY_p1_7f3c",
        },
        p2: { ownerId: "bob", title: "運用", note: "ATEMPLATE_CANARY_p2_91ad" },
      },
      memberships: {
        "p1-bob": { projectId: "p1", userId: "bob", canEdit: true },
        "p2-alice": { projectId: "p2", userId: "alice", canEdit: false },
      },
      todos: {
        t1: { projectId: "p1", title: "一覧を作る", done: false },
        t2: { projectId: "p1", title: "同期を確かめる", done: false },
        t3: { projectId: "p2", title: "監視を見る", done: false },
      },
    },
  }
);
