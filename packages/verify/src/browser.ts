/**
 * 検証で使うブラウザ。人ごとに 1 つのコンテキスト（クッキーを共有するタブの束）を作る。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { chromium, type Browser, type BrowserContext, type Locator, type Page, type Request } from 'playwright-core';

import type { Handle, Step, UserAuth, WriteStep } from './config.ts';

export async function openBrowser(): Promise<Browser> {
  try {
    return await chromium.launch({ headless: process.env.ATEMPLATE_HEADED !== '1' });
  } catch (error) {
    throw new Error(
      `Chromium を起動できない。インストール方法: node ${path.join(import.meta.dirname, '..', 'node_modules', 'playwright-core', 'cli.js')} install chromium\n${String(error)}`,
    );
  }
}

export interface Captured {
  readonly url: string;
  readonly status: number;
  readonly body: string;
}

export interface UserSession {
  readonly name: string;
  readonly context: BrowserContext;
  readonly captured: Captured[];
}

const TEXT_TYPES = /json|text|javascript|x-component|octet-stream/;

/**
 * サインインのボタンを押してから応答を待つまでの上限。応答は負荷の高い環境でも 0.1 秒かからない（2026-12-13 の測定）。
 * 60 秒を超えたのはボタンを押す操作が終わらなかったときで、延ばしても通らないので延ばさない。
 */
export const SIGN_IN_TIMEOUT = 60_000;

/**
 * 操作（act）と、その結果の待ち（wait）を同時に待つ。片方が失敗したら、もう片方を待たずに失敗にする。
 * 待ちを先に作って操作だけを await すると、操作が終わらない間に待ちが時間切れになったとき、
 * 誰も受け取らない拒否としてプロセスごと落ち、後片付け（元の値に戻す）も理由の報告もされなかった。
 */
export async function together<R>(wait: Promise<R>, act: Promise<unknown>): Promise<R> {
  const [result] = await Promise.all([wait, act]);
  return result;
}

/** 1 回失敗したら reset してからもう 1 度だけ試す。2 回とも失敗したら両方の理由を付けて失敗にする。 */
export async function retryOnce<R>(attempt: () => Promise<R>, reset: () => Promise<void>, what: string): Promise<R> {
  try {
    return await attempt();
  } catch (first) {
    try {
      await reset();
      return await attempt();
    } catch (second) {
      throw new Error(`${what}が 2 回とも終わらなかった。\n1 回目: ${String(first)}\n2 回目: ${String(second)}`);
    }
  }
}

/** 人のコンテキストを作り、そのコンテキストが受け取った応答の本文をすべて記録する。 */
export async function openUser(browser: Browser, baseURL: string, name: string, auth: UserAuth): Promise<UserSession> {
  const context = await browser.newContext(
    auth.kind === 'storageState' ? { baseURL, storageState: auth.file } : { baseURL },
  );
  const captured: Captured[] = [];
  context.on('response', (response) => {
    const type = response.headers()['content-type'] ?? '';
    if (!TEXT_TYPES.test(type) || type.includes('event-stream')) return;
    response
      .text()
      .then((body) => captured.push({ url: response.url(), status: response.status(), body }))
      .catch(() => {});
  });
  if (auth.kind === 'button') {
    const page = await context.newPage();
    await page.goto(auth.path, { waitUntil: 'networkidle', timeout: 180_000 });
    const button = page.getByRole('button', { name: auth.button });
    const response = await retryOnce(
      () =>
        together(
          // 押す操作の方を先に時間切れにする。押せない理由（要素を覆うもの、外れた要素など）は押す操作の失敗にだけ載るため。
          page.waitForResponse((each) => each.request().method() === 'POST', { timeout: SIGN_IN_TIMEOUT + 5_000 }),
          button.click({ timeout: SIGN_IN_TIMEOUT }),
        ),
      async () => {
        await page.reload({ waitUntil: 'networkidle', timeout: 180_000 });
      },
      `${name} のサインイン（${auth.path} の「${auth.button}」）`,
    );
    await page.waitForLoadState('networkidle');
    const cookies = await context.cookies();
    if (cookies.length === 0) {
      throw new Error(`${name} のサインインでクッキーが付かなかった（${response.status()} ${response.url()}: ${(await response.text()).slice(0, 200)}）`);
    }
    await page.close();
  }
  return { name, context, captured };
}

export function locate(page: Page, target: Handle): Locator {
  return page.getByRole(target.role as Parameters<Page['getByRole']>[0], {
    name: target.name,
    exact: target.exact ?? true,
  });
}

export async function perform(page: Page, step: WriteStep, value: string): Promise<void> {
  const target = locate(page, step);
  switch (step.action) {
    case 'fill':
      await target.fill(value);
      return;
    case 'select':
      await target.selectOption(value);
      return;
  }
}

/**
 * 権限を変える画面の操作を 1 つ行い、操作から出た POST の応答を待つ。
 * 応答を待たずに次へ進むと、取り消しが確定する前に書き込みを試し、正しいアプリを失敗にするため。
 */
export async function act(page: Page, step: Step): Promise<void> {
  const posts: Request[] = [];
  const listener = (request: Request): void => {
    if (request.method() === 'POST') posts.push(request);
  };
  page.on('request', listener);
  try {
    await operate(page, step);
    await page.waitForTimeout(500);
  } finally {
    page.off('request', listener);
  }
  await Promise.all(posts.map((request) => request.response().catch(() => null)));
}

async function operate(page: Page, step: Step): Promise<void> {
  const target = locate(page, step).first();
  switch (step.action) {
    case 'click':
      await target.click();
      break;
    case 'fill':
      await target.fill(step.value ?? '');
      break;
    case 'select':
      await target.selectOption(step.value ?? '');
      break;
    case 'check':
      await target.check();
      break;
    case 'uncheck':
      await target.uncheck();
      break;
  }
}

/** select で次に選ぶ値。今の値と違う最初の選択肢にし、書くたびに値が変わるようにする。 */
export async function nextChoice(page: Page, step: WriteStep): Promise<string> {
  const current = await locate(page, step).first().inputValue();
  const next = (step.values ?? []).find((each) => each !== current);
  if (next === undefined) throw new Error(`${step.name} の values に今の値（${current}）以外の選択肢が無い`);
  return next;
}

/** 書く要素の値が value になるまで待つ。select の書き込みが届いたかを確かめる。 */
export async function waitValue(page: Page, step: WriteStep, value: string, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  while (Date.now() < until) {
    try {
      if ((await locate(page, step).first().inputValue({ timeout: 1_000 })) === value) return true;
    } catch {
      // 要素がまだ描かれていない。
    }
    await page.waitForTimeout(200);
  }
  return false;
}

/**
 * 値がサーバーに保存されたかを、新しく開いたページの欄で確かめる。
 * 書いた画面の欄は送る前から値を持つので確かめにならず、書き込みが届く前にコンテキストを閉じると、
 * 元の値に戻したと報告したまま検証の書いた値がアプリのデータに残る。
 */
export async function waitStored(context: BrowserContext, url: string, step: WriteStep, value: string, timeoutMs: number): Promise<boolean> {
  const until = Date.now() + timeoutMs;
  do {
    const page = await context.newPage();
    try {
      await page.goto(url, { waitUntil: 'networkidle', timeout: 180_000 });
      if (await waitValue(page, step, value, 1_000)) return true;
    } finally {
      await page.close();
    }
  } while (Date.now() < until);
  return false;
}

/** 画面に見えている文字と入力欄の値に token があるか。 */
export async function shows(page: Page, token: string): Promise<boolean> {
  return page.evaluate((needle) => {
    if (document.body.innerText.includes(needle)) return true;
    for (const element of document.querySelectorAll('input, textarea, select')) {
      if ((element as HTMLInputElement).value.includes(needle)) return true;
    }
    return false;
  }, token);
}

export async function waitShows(page: Page, token: string, timeoutMs: number): Promise<boolean> {
  try {
    await page.waitForFunction(
      (needle) => {
        if (document.body.innerText.includes(needle)) return true;
        for (const element of document.querySelectorAll('input, textarea, select')) {
          if ((element as HTMLInputElement).value.includes(needle)) return true;
        }
        return false;
      },
      token,
      { timeout: timeoutMs },
    );
    return true;
  } catch {
    return false;
  }
}

export interface Evidence {
  readonly dir: string;
  file(name: string): string;
  json(name: string, value: unknown): void;
  snapshot(page: Page, name: string): Promise<void>;
}

export function evidence(dir: string): Evidence {
  mkdirSync(dir, { recursive: true });
  return {
    dir,
    file: (name) => path.join(dir, name),
    json(name, value) {
      writeFileSync(path.join(dir, name), `${JSON.stringify(value, null, 2)}\n`);
    },
    async snapshot(page, name) {
      // 証拠の撮影が失敗しても検証は止めない。撮れなかったことを残す。
      try {
        writeFileSync(path.join(dir, `${name}.aria.yaml`), await page.locator('body').ariaSnapshot({ timeout: 10_000 }));
      } catch (error) {
        writeFileSync(path.join(dir, `${name}.aria.error.txt`), String(error));
      }
      try {
        await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true, animations: 'disabled', timeout: 10_000 });
      } catch (error) {
        writeFileSync(path.join(dir, `${name}.png.error.txt`), String(error));
      }
    },
  };
}

export function runId(): string {
  return new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '').replace('T', '-');
}
