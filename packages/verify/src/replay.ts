import { randomBytes } from 'node:crypto';

import type { Page, Request } from 'playwright-core';

/**
 * 書き込みの送り直し用。reactive-state は操作ごとに operationId を持ち、同じ id で中身が違うと
 * OPERATION_REUSED で断る。送り直しは新しい id にして、断られた理由が権限や上限になるようにする。
 */
export function freshOperation(body: string): string {
  return body.replace(/"operationId":"[0-9a-f]+"/g, () => `"operationId":"${randomBytes(16).toString('hex')}"`);
}

export interface CapturedWrite {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

const REPLAY_HEADERS = ['next-action', 'next-router-state-tree', 'content-type', 'accept'];

/** 操作の間に出た Server Action のリクエストを記録する。 */
export async function captureWrites(page: Page, act: () => Promise<void>, settleMs: number): Promise<CapturedWrite[]> {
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

/** 応答の本文から、受け付けたかと断られた理由を読む。 */
export function replayOutcome(text: string): { readonly accepted: boolean; readonly code: string } {
  const accepted = /"ok":true/.test(text);
  const code = /"code":"([A-Z_]+)"/.exec(text)?.[1] ?? /"error":"([^"]{1,60})"/.exec(text)?.[1] ?? '理由不明';
  return { accepted, code };
}
