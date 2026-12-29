"use client";

import { useActionState } from "react";
import { setUserAccess, type ActionResult } from "./actions";

const ROLES = ["salesperson", "manager", "admin"] as const;

export function UserAccessForm({
  userId,
  roles,
  isActive,
  isSelf,
}: {
  userId: string;
  roles: string[];
  isActive: boolean;
  isSelf: boolean;
}) {
  const [state, action, pending] = useActionState<ActionResult, FormData>(setUserAccess, {});

  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="userId" value={userId} />
      {ROLES.map((r) => (
        <label key={r} className="flex items-center gap-1.5 text-sm text-zinc-700">
          <input
            type="checkbox"
            name="roles"
            value={r}
            defaultChecked={roles.includes(r)}
            disabled={isSelf && r === "admin"}
            className="h-4 w-4 rounded border-zinc-300"
          />
          {r}
          {isSelf && r === "admin" ? <input type="hidden" name="roles" value="admin" /> : null}
        </label>
      ))}
      <label className="flex items-center gap-1.5 text-sm text-zinc-700">
        <input
          type="checkbox"
          name="isActive"
          defaultChecked={isActive}
          disabled={isSelf}
          className="h-4 w-4 rounded border-zinc-300"
        />
        active
        {isSelf ? <input type="hidden" name="isActive" value="on" /> : null}
      </label>
      <button
        type="submit"
        disabled={pending}
        className="rounded-md border border-zinc-300 px-2.5 py-1 text-sm text-zinc-800 hover:bg-zinc-50 disabled:opacity-60"
      >
        {pending ? "Saving…" : "Save"}
      </button>
      {state.ok ? <span className="text-sm text-green-700">Saved</span> : null}
      {state.error ? (
        <span role="alert" className="text-sm text-red-700">
          {state.error}
          {state.reference ? <span className="ml-1 font-mono text-xs">({state.reference})</span> : null}
        </span>
      ) : null}
    </form>
  );
}
