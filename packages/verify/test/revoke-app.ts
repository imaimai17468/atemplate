/**
 * 権限の取り消しの検証を試すための小さなアプリ。reactive-state の代わりに、
 * Server Action と同じ形の POST（next-action ヘッダーと operationId）で書き、開いたタブは今の値を繰り返し取りに来る。
 *
 * - `write-after-revoke`: 書き込みの権限を、取り消す前の役割で判断する（取り消した後も書き込みが通る）。
 * - `leak-after-revoke`: 開いたタブへの配信を、タブを開いたときの役割で判断する（取り消した後も値が届く）。
 * - `lose-restore`: 最初の値に戻す書き込みを、受け付けたと答えて保存しない（検証の書いた値がデータに残る）。
 */
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export type Level = 'none' | 'read' | 'write';
export type Bug = 'none' | 'write-after-revoke' | 'leak-after-revoke' | 'lose-restore';

export interface RevokeApp {
  readonly url: string;
  close(): Promise<void>;
}

const NAMES = ['alice', 'bob', 'carol'];
const capital = (name: string): string => `${name[0]?.toUpperCase()}${name.slice(1)}`;

function userOf(request: IncomingMessage): string | null {
  const match = /(?:^|; )user=([a-z]+)/.exec(request.headers.cookie ?? '');
  return match?.[1] ?? null;
}

async function body(request: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of request) text += String(chunk);
  return text;
}

const escape = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

const SCRIPT = `
const box = document.getElementById('doc');
const TAB = crypto.randomUUID();
function render(state) {
  if (state.level === 'none') { box.innerHTML = '<p>権限がありません</p>'; return; }
  let input = box.querySelector('input');
  if (input === null) {
    box.innerHTML = '<input aria-label="タイトル">';
    input = box.querySelector('input');
  }
  if (input.dataset.wired !== '1') {
    input.dataset.wired = '1';
    input.addEventListener('input', () => {
      fetch('/write', { method: 'POST', headers: { 'next-action': 'w', 'content-type': 'text/plain;charset=UTF-8' },
        body: JSON.stringify([{ operationId: crypto.randomUUID().replaceAll('-', ''), value: input.value }]) });
    });
  }
  input.readOnly = state.level !== 'write';
  input.value = state.title;
}
// EventSource は接続が続くため、検証が待つ networkidle にならない。間を空けて取りに行く。
async function poll() {
  const response = await fetch('/state?tab=' + TAB).catch(() => null);
  if (response !== null && response.ok) render(await response.json());
  setTimeout(poll, 700);
}
poll();
`;

export async function startRevokeApp(bug: Bug): Promise<RevokeApp> {
  let title = 'はじめ';
  const levels = new Map<string, Level>([
    ['alice', 'write'],
    ['bob', 'write'],
    ['carol', 'none'],
  ]);
  const initial = new Map(levels);
  /** タブごとの、最初に取りに来たときの役割。leak-after-revoke はこれで配信を判断する。 */
  const opened = new Map<string, Level>();
  const level = (user: string | null): Level => (user === null ? 'none' : (levels.get(user) ?? 'none'));

  const stateFor = (user: string | null, tab: string): string => {
    if (!opened.has(tab)) opened.set(tab, level(user));
    const seen = bug === 'leak-after-revoke' && opened.get(tab) !== 'none' && level(user) === 'none' ? 'read' : level(user);
    return JSON.stringify(seen === 'none' ? { level: 'none' } : { level: seen, title });
  };

  const server = createServer((request, response) => {
    void (async () => {
      const url = new URL(request.url ?? '/', 'http://localhost');
      const user = userOf(request);
      const html = (content: string): void => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><html><body>${content}</body></html>`);
      };
      if (request.method === 'GET' && url.pathname === '/') {
        html(NAMES.map((name) => `<button onclick="fetch('/signin?user=${name}',{method:'POST'})">${capital(name)} としてサインイン</button>`).join(''));
        return;
      }
      if (request.method === 'POST' && url.pathname === '/signin') {
        response.writeHead(200, { 'set-cookie': `user=${url.searchParams.get('user') ?? ''}; Path=/`, 'content-type': 'application/json' });
        response.end('{"ok":true}');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/doc') {
        const mine = level(user);
        const content = mine === 'none' ? '<p>権限がありません</p>' : `<input aria-label="タイトル" value="${escape(title)}"${mine === 'write' ? '' : ' readonly'}>`;
        html(`<main id="doc">${content}</main><script>${SCRIPT}</script>`);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/members') {
        if (user !== 'alice') {
          html('<p>権限がありません</p>');
          return;
        }
        html(
          `<button onclick="fetch('/level?user=bob&level=none',{method:'POST'})">bob を外す</button>` +
            `<button onclick="fetch('/level?user=bob&level=write',{method:'POST'})">bob を戻す</button>` +
            `<label><input type="checkbox" ${level('bob') === 'write' ? 'checked' : ''} onchange="fetch('/level?user=bob&level='+(this.checked?'write':'read'),{method:'POST'})">bob の編集権限</label>`,
        );
        return;
      }
      if (request.method === 'POST' && url.pathname === '/level') {
        if (user !== 'alice') {
          response.writeHead(403).end();
          return;
        }
        levels.set(url.searchParams.get('user') ?? '', (url.searchParams.get('level') ?? 'none') as Level);
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
        return;
      }
      if (request.method === 'POST' && url.pathname === '/write') {
        const allowed = (bug === 'write-after-revoke' ? (user === null ? 'none' : initial.get(user)) : level(user)) === 'write';
        const [operation] = JSON.parse(await body(request)) as Array<{ value: string }>;
        if (!allowed || operation === undefined) {
          response.writeHead(403, { 'content-type': 'application/json' }).end('{"ok":false,"code":"FORBIDDEN"}');
          return;
        }
        if (!(bug === 'lose-restore' && operation.value === 'はじめ')) title = operation.value;
        response.writeHead(200, { 'content-type': 'application/json' }).end('{"ok":true}');
        return;
      }
      if (request.method === 'GET' && url.pathname === '/state') {
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(stateFor(user, url.searchParams.get('tab') ?? ''));
        return;
      }
      response.writeHead(404).end();
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}
