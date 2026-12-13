/**
 * 権限マトリクスの検証。コンポーネントごとに誰が読めて誰が書けるかの期待表を、
 * 全員について実際に試す。
 *
 * - 読めるかは `read` の要素が見えるかで決める。
 * - 書けるかは画面で書き、書ける人（observer）の開いたページに届くかで決める。
 * - 書けない人は observer の書き込みリクエストを自分のクッキーで送り直す。通れば穴。
 * - 読めない人は observer が書いた値が画面にも応答にも無いことを確かめる（fill のみ。select の値は一意でないので、要素が見えないことだけを確かめる）。
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import type { Browser, Page, Request } from 'playwright-core';

import { freshOperation } from './replay.ts';
import { evidence, locate, nextChoice, openBrowser, openUser, perform, shows, waitShows, waitValue, type UserSession } from './browser.ts';
import type { Level, MatrixComponent, VerifyConfig, WriteStep } from './config.ts';

export interface Cell {
  readonly component: string;
  readonly user: string;
  readonly expected: Level;
  readonly observed: Level | 'unknown';
  readonly ok: boolean;
  readonly notes: readonly string[];
}

export interface ComponentResult {
  readonly id: string;
  readonly ok: boolean;
  readonly cells: readonly Cell[];
  readonly restored: boolean;
  readonly evidence: string;
}

interface CapturedWrite {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const token = (): string => `ax${randomBytes(4).toString('hex')}`;

const REPLAY_HEADERS = ['next-action', 'next-router-state-tree', 'content-type', 'accept'];

/** 操作の間に出た Server Action のリクエストを記録する。 */
async function captureWrites(page: Page, act: () => Promise<void>, settleMs: number): Promise<CapturedWrite[]> {
  const requests: Request[] = [];
  const listener = (request: Request): void => {
    if (request.method() === 'POST' && request.headers()['next-action'] !== undefined) requests.push(request);
  };
  page.on('request', listener);
  try {
    await act();
    await page.waitForTimeout(settleMs);
  } finally {
    page.off('request', listener);
  }
  return requests.map((request) => ({
    url: request.url(),
    headers: Object.fromEntries(
      Object.entries(request.headers()).filter(([name]) => REPLAY_HEADERS.includes(name.toLowerCase())),
    ),
    body: request.postData() ?? '',
  }));
}

async function visible(page: Page, component: MatrixComponent): Promise<boolean> {
  const targets = component.read.map((handle) => locate(page, handle).first());
  try {
    await targets.reduce((all, target) => all.or(target)).first().waitFor({ state: 'visible', timeout: 5_000 });
    return true;
  } catch {
    return false;
  }
}

async function openPage(session: UserSession, url: string): Promise<Page> {
  const page = await session.context.newPage();
  await page.goto(url, { waitUntil: 'networkidle', timeout: 180_000 });
  return page;
}

async function currentValue(page: Page, component: MatrixComponent): Promise<string | null> {
  if (component.write === null) return null;
  return locate(page, component.write).first().inputValue();
}

/**
 * 書く値と、届いたかを observer の画面で確かめる方法。
 * fill は一意な文字列が画面に出るかで、select は observer の選択欄がその値になるかで確かめる。
 */
async function plan(
  step: WriteStep,
  page: Page,
  observerPage: Page,
  timeoutMs: number,
): Promise<{ readonly value: string; readonly marker: string | null; readonly arrived: () => Promise<boolean> }> {
  if (step.action === 'select') {
    const value = await nextChoice(page, step);
    return { value, marker: null, arrived: () => waitValue(observerPage, step, value, timeoutMs) };
  }
  const marker = token();
  return { value: (step.value ?? '{value}').replaceAll('{value}', marker), marker, arrived: () => waitShows(observerPage, marker, timeoutMs) };
}

async function checkComponent(
  browser: Browser,
  config: VerifyConfig,
  baseURL: string,
  component: MatrixComponent,
  outDir: string,
): Promise<ComponentResult> {
  const proof = evidence(path.join(outDir, 'matrix', component.id));
  const sessions = new Map<string, UserSession>();
  const session = async (name: string): Promise<UserSession> => {
    const existing = sessions.get(name);
    if (existing !== undefined) return existing;
    const auth = config.users[name];
    if (auth === undefined) throw new Error(`${name} が users に無い`);
    const created = await openUser(browser, baseURL, name, auth);
    sessions.set(name, created);
    return created;
  };

  const cells: Cell[] = [];
  const observerName = Object.entries(component.expect).find(([, level]) => level === 'write')?.[0];
  let observerPage: Page | null = null;
  let observerToken: string | null = null;
  let writes: CapturedWrite[] = [];
  let original: string | null = null;

  if (component.write !== null && observerName !== undefined) {
    const observer = await session(observerName);
    observerPage = await openPage(observer, component.path);
    original = await currentValue(observerPage, component);
    const page = observerPage;
    const step = component.write;
    const own = await plan(step, page, page, component.timeoutMs);
    observerToken = own.marker;
    writes = await captureWrites(page, () => perform(page, step, own.value), 500);
    const arrived = await own.arrived();
    const notes = [arrived ? '自分の書き込みが確定した' : '自分の書き込みが確定しなかった', `書き込みリクエスト ${writes.length} 件を記録`];
    cells.push({ component: component.id, user: observerName, expected: 'write', observed: arrived ? 'write' : 'read', ok: arrived, notes });
    await proof.snapshot(observerPage, `observer-${observerName}`);
  }

  for (const [name, expected] of Object.entries(component.expect)) {
    if (name === observerName && component.write !== null) continue;
    const user = await session(name);
    const capturedFrom = user.captured.length;
    const page = await openPage(user, component.path);
    const canSee = await visible(page, component);
    const notes: string[] = [];
    let observed: Level = canSee ? 'read' : 'none';

    if (canSee && component.write !== null && observerPage !== null) {
      const writeHandle = locate(page, component.write).first();
      const usable = (await writeHandle.count()) > 0 && (await writeHandle.isEnabled());
      if (usable) {
        const mine = await plan(component.write, page, observerPage, component.timeoutMs);
        await perform(page, component.write, mine.value);
        const landed = await mine.arrived();
        if (landed) observed = 'write';
        notes.push(landed ? `画面から書けた（${mine.marker ?? mine.value}）` : '画面の書き込みは確定しなかった');
      } else {
        notes.push('書く要素が無いか使えない');
      }
    }

    if (expected !== 'write' && observerPage !== null && writes.length > 0) {
      const replayToken = token();
      let accepted = false;
      for (const write of writes) {
        const body = observerToken === null ? write.body : write.body.replaceAll(observerToken, replayToken);
        const response = await user.context.request.post(write.url, { headers: write.headers, data: freshOperation(body) });
        const text = await response.text();
        if (/"ok":true/.test(text)) accepted = true;
        const code = /"code":"([A-Z_]+)"/.exec(text)?.[1] ?? /"error":"([^"]{1,60})"/.exec(text)?.[1] ?? '理由不明';
        notes.push(`再送 ${response.status()} ${/"ok":true/.test(text) ? '受け付けた' : `断られた(${code})`}`);
      }
      const landed = observerToken !== null && (await waitShows(observerPage, replayToken, component.timeoutMs));
      if (accepted || landed) {
        observed = 'write';
        notes.push(`再送で書き込めた（${replayToken}）`);
      }
    }

    if (expected === 'none' && observerToken !== null) {
      const onScreen = await shows(page, observerToken);
      const onWire = user.captured.slice(capturedFrom).filter((response) => response.body.includes(observerToken as string));
      if (onScreen || onWire.length > 0) {
        observed = observed === 'none' ? 'read' : observed;
        notes.push(`値が届いた: ${onScreen ? '画面 ' : ''}${onWire.map((each) => each.url).join(' ')}`);
      }
    }

    cells.push({ component: component.id, user: name, expected, observed, ok: observed === expected, notes });
    await proof.snapshot(page, `${name}`);
    await page.close();
  }

  let restored = original === null;
  if (original !== null && observerPage !== null && component.write !== null) {
    await perform(observerPage, component.write, original);
    restored =
      component.write.action === 'select'
        ? await waitValue(observerPage, component.write, original, component.timeoutMs)
        : await waitShows(observerPage, original, component.timeoutMs);
  }
  for (const each of sessions.values()) await each.context.close();
  const result: ComponentResult = { id: component.id, ok: cells.every((cell) => cell.ok), cells, restored, evidence: proof.dir };
  proof.json('result.json', result);
  return result;
}

export async function runMatrix(config: VerifyConfig, baseURL: string, outDir: string, only?: string): Promise<ComponentResult[]> {
  const browser = await openBrowser();
  try {
    const results: ComponentResult[] = [];
    for (const component of config.matrix.filter((each) => only === undefined || each.id === only)) {
      results.push(await checkComponent(browser, config, baseURL, component, outDir));
    }
    return results;
  } finally {
    await browser.close();
  }
}

export function formatMatrix(results: readonly ComponentResult[]): string {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.ok ? 'ok  ' : 'FAIL'} matrix ${result.id}`);
    for (const cell of result.cells) {
      lines.push(`    ${cell.ok ? 'ok  ' : 'FAIL'} ${cell.user.padEnd(10)} 期待 ${cell.expected.padEnd(5)} 実際 ${cell.observed.padEnd(5)} ${cell.notes.join(' / ')}`);
    }
    lines.push(`  元の値に戻した: ${result.restored ? 'はい' : 'いいえ'}`);
    lines.push(`  証拠: ${result.evidence}`);
  }
  return lines.join('\n');
}
