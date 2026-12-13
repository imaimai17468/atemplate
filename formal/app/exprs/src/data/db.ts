import { database, table, text } from "@arkorlab/reactive-state/server";

export const db = database(
  {
    projects: table({ ownerId: text(), title: text() }),
    memberships: table({ projectId: text(), userId: text(), role: text() }),
    tasks: table({ projectId: text(), title: text() }),
    comments: table({ projectId: text(), taskId: text(), body: text() }),
  },
  {
    seed: {
      projects: {
        p1: { ownerId: "alice", title: "A" },
        p2: { ownerId: "bob", title: "B" },
      },
      memberships: {
        m1: { projectId: "p1", userId: "bob", role: "viewer" },
      },
      tasks: {
        t1: { projectId: "p1", title: "x" },
        t2: { projectId: "p2", title: "y" },
      },
      comments: {
        c1: { projectId: "p1", taskId: "t1", body: "a" },
        c2: { projectId: "p2", taskId: "t2", body: "b" },
      },
    },
  },
);
