import { requireUser } from "@arkorlab/reactive-state/server";

import { createTodo } from "@/data/todos.operations";
import { assertCanEditProject } from "@/features/todos/todos.authz";

export default async function NewTodo({ projectId }: { projectId: string }) {
  const user = await requireUser();
  await assertCanEditProject(user, projectId);

  return (
    <form
      action={createTodo.bind(null, projectId)}
      className="flex items-end gap-2"
    >
      <label className="flex-1 space-y-1">
        <span className="block text-sm">新しい Todo</span>
        <input
          name="title"
          required
          maxLength={200}
          className="w-full rounded border px-2 py-1"
        />
      </label>
      <button type="submit" className="py-1">
        足す
      </button>
    </form>
  );
}
