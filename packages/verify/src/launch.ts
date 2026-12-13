/**
 * `reactive dev` を検証用に立て、使える状態まで待つ。立てたものだけを止める。
 * 状態は <app>/.atemplate/run/launch.json に書く。
 */
import { spawn } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface LaunchState {
  readonly pid: number;
  readonly url: string;
  readonly port: number;
  readonly authorityPort: number;
  readonly log: string;
  readonly app: string;
  readonly startedAt: string;
}

export function statePath(app: string): string {
  return path.join(path.resolve(app), '.atemplate', 'run', 'launch.json');
}

export function readLaunch(app: string): LaunchState | null {
  try {
    return JSON.parse(readFileSync(statePath(app), 'utf8')) as LaunchState;
  } catch {
    return null;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** 起動できないことがログから分かる失敗。待っても変わらないので、すぐに止める。 */
const FATAL = /EADDRINUSE|Failed to start server/;

/**
 * 最初のページが 200 を返し、authority が動き出すまで待つ。最初のコンパイルは遅いので長めに待つ。
 * pid を渡すと、そのプロセスが終わった時点で待つのをやめる。
 */
export async function waitReady(url: string, log: string, timeoutMs: number, pid?: number): Promise<void> {
  const until = Date.now() + timeoutMs;
  let last = '';
  while (Date.now() < until) {
    const text = existsSync(log) ? readFileSync(log, 'utf8') : '';
    if (FATAL.test(text) || (pid !== undefined && !alive(pid))) {
      const port = /EADDRINUSE/.test(text) ? `ポートが使用中。--port か環境変数 ATEMPLATE_PORT で別のポートを指定する。\n` : '';
      throw new Error(`${url} の起動に失敗した。${port}ログの末尾:\n${text.split('\n').slice(-20).join('\n')}`);
    }
    if (/authority http:\/\//.test(text)) {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
        if (response.status === 200) return;
        last = `HTTP ${response.status}`;
      } catch (error) {
        last = String(error);
      }
    } else if (/\[compile\]|Error:|ERR_/.test(text)) {
      last = text.split('\n').slice(-20).join('\n');
    }
    await delay(1000);
  }
  throw new Error(`${url} が使える状態にならなかった。最後の様子:\n${last}`);
}

export interface LaunchOptions {
  readonly app: string;
  readonly port: number;
  readonly authorityPort?: number;
  readonly fresh?: boolean;
  readonly timeoutMs?: number;
}

export async function launch(options: LaunchOptions): Promise<LaunchState> {
  const app = path.resolve(options.app);
  const existing = readLaunch(app);
  if (existing !== null && alive(existing.pid)) {
    throw new Error(`${app} では pid ${existing.pid} が既に実行中（${existing.url}）。atemplate cleanup --app ${app} で停止する。`);
  }
  // node_modules/.bin を使わない。link: の先が install の後にできると bin が張られないため。
  const bin = path.join(app, 'node_modules', '@arkorlab', 'reactive-state', 'src', 'cli', 'reactive.ts');
  if (!existsSync(bin)) throw new Error(`${bin} が無い。アプリの依存をインストールする。`);
  if (options.fresh === true) rmSync(path.join(app, '.data', 'authority'), { recursive: true, force: true });
  const runDir = path.dirname(statePath(app));
  mkdirSync(runDir, { recursive: true });
  const log = path.join(runDir, 'dev.log');
  const out = openSync(log, 'w');
  const authorityPort = options.authorityPort ?? options.port + 1000;
  const child = spawn(process.execPath, [bin, 'dev', '--port', String(options.port), '--hostname', '127.0.0.1'], {
    cwd: app,
    detached: true,
    stdio: ['ignore', out, out],
    env: { ...process.env, REACTIVE_ENGINE_PORT: String(authorityPort), NEXT_TELEMETRY_DISABLED: '1' },
  });
  closeSync(out);
  child.unref();
  if (child.pid === undefined) throw new Error('reactive dev を起動できなかった');
  const state: LaunchState = {
    pid: child.pid,
    url: `http://127.0.0.1:${options.port}`,
    port: options.port,
    authorityPort,
    log,
    app,
    startedAt: new Date().toISOString(),
  };
  writeFileSync(statePath(app), `${JSON.stringify(state, null, 2)}\n`);
  try {
    await waitReady(`${state.url}/`, log, options.timeoutMs ?? 240_000, child.pid);
  } catch (error) {
    stop(app);
    throw error;
  }
  return state;
}

/** launch が立てたプロセスのグループだけを止める。名前では止めない。 */
export function stop(app: string): boolean {
  const state = readLaunch(app);
  if (state === null) return false;
  if (alive(state.pid)) {
    try {
      process.kill(-state.pid, 'SIGTERM');
    } catch {
      process.kill(state.pid, 'SIGTERM');
    }
  }
  rmSync(statePath(app), { force: true });
  return true;
}

export interface InstanceCheck {
  readonly ok: boolean;
  readonly lines: readonly string[];
}

/** 立てたインスタンスが検証に使えるかを読むだけで調べる。 */
export async function instanceDoctor(app: string): Promise<InstanceCheck> {
  const state = readLaunch(app);
  if (state === null) return { ok: false, lines: ['launch.json が無い。atemplate launch で起動する。'] };
  const lines = [`pid ${state.pid} ${alive(state.pid) ? '動いている' : '止まっている'}`, `url ${state.url}`];
  if (!alive(state.pid)) return { ok: false, lines };
  try {
    const response = await fetch(`${state.url}/`, { signal: AbortSignal.timeout(30_000) });
    lines.push(`GET / → ${response.status}`);
    if (response.status !== 200) return { ok: false, lines };
  } catch (error) {
    lines.push(`GET / → ${String(error)}`);
    return { ok: false, lines };
  }
  return { ok: true, lines };
}
