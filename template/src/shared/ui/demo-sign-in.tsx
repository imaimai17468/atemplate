"use client";

import { useRouter } from "next/navigation";
import { useSyncExternalStore, useTransition } from "react";

/** 開発用のデモのサインイン。本番では自分のセッションに替える（reactive-state の guides/authentication.md）。 */
const USERS = [
  { id: "alice", name: "Alice" },
  { id: "bob", name: "Bob" },
  { id: "carol", name: "Carol" },
] as const;

/**
 * サインイン中の人の id を置く場所。セッションのクッキーは HttpOnly で読めず、
 * layout は静的な殻なのでサーバーでセッションを読まない。サインインの応答が通った id をブラウザに置いて読む。
 * セッションと同じ 1 日で期限が切れたものとして扱う。
 * 表示は最後に通ったサインインの記録なので、authority の再起動などでセッションが消えるとずれる。ずれたら「入り直す」を押す。
 */
const KEY = "atemplate-demo-user";
const SESSION_MS = 24 * 60 * 60 * 1000;

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // ほかのタブでのサインインも映す。
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

function readSignedIn(): string | null {
  try {
    const [user, until] = (localStorage.getItem(KEY) ?? "").split(" ");
    return user !== undefined && user !== "" && Number(until) > Date.now()
      ? user
      : null;
  } catch {
    return null;
  }
}

function rememberSignedIn(user: string): void {
  try {
    localStorage.setItem(KEY, `${user} ${String(Date.now() + SESSION_MS)}`);
  } catch {
    // 置けなければサインイン前と同じ表示のままにする。
  }
  for (const listener of listeners) {
    listener();
  }
}

export function DemoSignIn() {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // サーバーと静的な殻ではサインイン前として描き、ブラウザに置いた id を読んで描き直す。
  const signedIn = useSyncExternalStore(subscribe, readSignedIn, () => null);
  const current = USERS.find((user) => user.id === signedIn);
  const signIn = (user: string) => {
    startTransition(async () => {
      const response = await fetch("/api/reactive-state/session", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ user }),
      });
      if (response.ok) {
        rememberSignedIn(user);
      }
      router.refresh();
    });
  };
  return (
    <nav
      aria-label="デモのサインイン"
      aria-busy={pending}
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      {current === undefined ? null : (
        <>
          <p className="font-semibold">{current.name} でサインイン中</p>
          <button
            type="button"
            className="mr-2 rounded border px-2"
            onClick={() => {
              signIn(current.id);
            }}
          >
            入り直す
          </button>
        </>
      )}
      {USERS.filter((user) => user !== current).map((user) => (
        <button
          key={user.id}
          type="button"
          className="rounded border px-2"
          onClick={() => {
            signIn(user.id);
          }}
        >
          {user.name} としてサインイン
        </button>
      ))}
    </nav>
  );
}
