/**
 * 上限の境界の検証。reference/limits.md の上限ちょうどは通り、1 つ超えは決められたエラーコードで
 * 断られることを確かめる。
 *
 * 上限ちょうどは画面から書く。超えた値は同じ人の書き込みリクエストを値だけ変えて送り直す。
 * 画面が入力を切り詰めてもサーバーの検査を試せる。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import type { Page, Request } from 'playwright-core';

import { databaseFile } from './refusals.ts';
import { freshOperation } from './replay.ts';
import { evidence, locate, openBrowser, openUser, waitShows, waitStored } from './browser.ts';
import type { VerifyConfig, WriteStep } from './config.ts';

/** reactive-state の text の上限（MAX_TEXT_LENGTH）。 */
export const MAX_TEXT_LENGTH = 2000;

export interface TextField {
  readonly table: string;
  readonly field: string;
  readonly maxLength: number;
}

function matchingParen(text: string, open: number): number {
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(') depth += 1;
    else if (char === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

/** `database({ name: table({ field: text({ maxLength: N }) }) })` から text の上限を読む。 */
export function textFields(source: string): TextField[] {
  const fields: TextField[] = [];
  for (const table of source.matchAll(/(\w+)\s*:\s*table\s*\(/g)) {
    const open = (table.index ?? 0) + table[0].length - 1;
    const close = matchingParen(source, open);
    if (close < 0) continue;
    const body = source.slice(open, close);
    for (const field of body.matchAll(/(\w+)\s*:\s*text\s*\(\s*\{([^}]*)\}/g)) {
      const max = /maxLength\s*:\s*([\d_]+)/.exec(field[2] ?? '');
      fields.push({
        table: table[1] as string,
        field: field[1] as string,
        maxLength: max === null ? MAX_TEXT_LENGTH : Number((max[1] as string).replaceAll('_', '')),
      });
    }
  }
  return fields;
}

export interface LimitCase {
  readonly name: string;
  readonly value: string;
  readonly units: number;
  readonly expect: 'accept' | 'refuse';
}

/** 上限 N の text について試す値。UTF-16 の単位で数える。 */
export function textCases(maxLength: number, prefix: string): LimitCase[] {
  const pad = (length: number): string => (prefix + 'a'.repeat(Math.max(0, length - prefix.length))).slice(0, length);
  const emoji = '😀';
  return [
    { name: 'ちょうど', value: pad(maxLength), units: maxLength, expect: 'accept' },
    { name: '1 つ超え', value: pad(maxLength + 1), units: maxLength + 1, expect: 'refuse' },
    { name: '絵文字でちょうど', value: pad(maxLength - 2) + emoji, units: maxLength, expect: 'accept' },
    { name: '絵文字で 1 つ超え', value: pad(maxLength - 1) + emoji, units: maxLength + 1, expect: 'refuse' },
  ];
}

export interface LimitSpec {
  readonly id: string;
  readonly path: string;
  readonly user: string;
  readonly field: string;
  readonly write: WriteStep;
  readonly code: string;
}

export function parseLimits(raw: Readonly<Record<string, unknown>>): LimitSpec[] {
  const list = raw.limits;
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new Error('limits は配列にする');
  return list.map((item: Record<string, unknown>, index) => {
    const where = `limits[${index}]`;
    for (const key of ['id', 'path', 'user', 'field']) {
      if (typeof item[key] !== 'string') throw new Error(`${where}.${key} が必要`);
    }
    const write = item.write as WriteStep | undefined;
    if (write === undefined || write.action !== 'fill') throw new Error(`${where}.write は action "fill" の要素にする`);
    return {
      id: item.id as string,
      path: item.path as string,
      user: item.user as string,
      field: item.field as string,
      write: { ...write, exact: write.exact ?? true },
      code: typeof item.code === 'string' ? item.code : 'INVALID_VALUE',
    };
  });
}

export interface CaseResult {
  readonly name: string;
  readonly units: number;
  readonly expect: 'accept' | 'refuse';
  readonly ok: boolean;
  readonly detail: string;
}

export interface LimitResult {
  readonly id: string;
  readonly field: string;
  readonly maxLength: number;
  readonly ok: boolean;
  readonly cases: readonly CaseResult[];
  readonly restored: boolean;
  readonly evidence: string;
}

interface Captured {
  readonly url: string;
  readonly headers: Record<string, string>;
  readonly body: string;
}

async function writeOnce(page: Page, step: WriteStep, value: string): Promise<{ captured: Captured | null; response: string }> {
  let found: Request | null = null;
  const listener = (request: Request): void => {
    const body = request.postData() ?? '';
    if (request.method() === 'POST' && request.headers()['next-action'] !== undefined && body.includes(JSON.stringify(value).slice(1, 40))) {
      found = request;
    }
  };
  page.on('request', listener);
  await locate(page, step).fill(value);
  await page.waitForTimeout(1500);
  page.off('request', listener);
  const request = found as Request | null;
  if (request === null) return { captured: null, response: '' };
  const response = await request.response();
  return {
    captured: {
      url: request.url(),
      headers: Object.fromEntries(
        Object.entries(request.headers()).filter(([name]) => ['next-action', 'next-router-state-tree', 'content-type', 'accept'].includes(name)),
      ),
      body: request.postData() ?? '',
    },
    response: (await response?.text()) ?? '',
  };
}

function jsonInner(value: string): string {
  return JSON.stringify(value).slice(1, -1);
}

export async function runLimits(config: VerifyConfig, app: string, baseURL: string, outDir: string, only?: string): Promise<LimitResult[]> {
  const specs = parseLimits(config.raw).filter((spec) => only === undefined || spec.id === only);
  const dbFile = databaseFile(app);
  const fields = textFields(readFileSync(dbFile, 'utf8'));
  const browser = await openBrowser();
  const results: LimitResult[] = [];
  try {
    for (const spec of specs) {
      const [table, name] = spec.field.split('.');
      const field = fields.find((each) => each.table === table && each.field === name);
      if (field === undefined) throw new Error(`${spec.field} の text 宣言が ${dbFile} に無い`);
      const proof = evidence(path.join(outDir, 'limits', spec.id));
      const auth = config.users[spec.user];
      if (auth === undefined) throw new Error(`${spec.user} が users に無い`);
      const session = await openUser(browser, baseURL, spec.user, auth);
      const page = await session.context.newPage();
      await page.goto(spec.path, { waitUntil: 'networkidle', timeout: 180_000 });
      const original = await locate(page, spec.write).inputValue();
      const cases: CaseResult[] = [];
      const prefix = `ax${Date.now().toString(36)}`;
      const all = textCases(field.maxLength, prefix);
      const base = all[0] as LimitCase;
      const first = await writeOnce(page, spec.write, base.value);
      const committed = await waitShows(page, base.value.slice(0, 40), 10_000);
      cases.push({
        name: base.name,
        units: base.units,
        expect: 'accept',
        ok: first.captured !== null && /"ok":true/.test(first.response) && committed,
        detail: first.captured === null ? '書き込みリクエストが出なかった' : /"ok":true/.test(first.response) ? '受け付けた' : `断られた: ${first.response.slice(0, 160)}`,
      });
      for (const limitCase of all.slice(1)) {
        if (first.captured === null) {
          cases.push({ ...limitCase, ok: false, detail: '再送する元のリクエストが無い' });
          continue;
        }
        const replaced = first.captured.body.replaceAll(jsonInner(base.value), jsonInner(limitCase.value));
        if (replaced === first.captured.body) {
          cases.push({ ...limitCase, ok: false, detail: '書き込みリクエストに値が見つからない' });
          continue;
        }
        const response = await session.context.request.post(first.captured.url, { headers: first.captured.headers, data: freshOperation(replaced) });
        const text = await response.text();
        const accepted = /"ok":true/.test(text);
        const code = /"code":"([A-Z_]+)"/.exec(text)?.[1] ?? null;
        const ok = limitCase.expect === 'accept' ? accepted : !accepted && code === spec.code;
        cases.push({
          name: limitCase.name,
          units: limitCase.units,
          expect: limitCase.expect,
          ok,
          detail: accepted ? '受け付けた' : `断られた(${code ?? '理由不明'})`,
        });
      }
      await page.reload({ waitUntil: 'networkidle' });
      const after = await locate(page, spec.write).inputValue();
      const accepted = all.filter((each, index) => each.expect === 'accept' && cases[index]?.ok === true);
      const lastAccepted = accepted.at(-1);
      if (lastAccepted !== undefined && after !== lastAccepted.value) {
        cases.push({ name: '保存された値', units: after.length, expect: 'accept', ok: false, detail: `最後に通った値と違う（${after.length} 単位）` });
      }
      await proof.snapshot(page, 'after');
      await locate(page, spec.write).fill(original);
      const restored = await waitStored(session.context, spec.path, spec.write, original, 10_000);
      const result: LimitResult = {
        id: spec.id,
        field: spec.field,
        maxLength: field.maxLength,
        ok: cases.every((each) => each.ok) && restored,
        cases,
        restored,
        evidence: proof.dir,
      };
      proof.json('result.json', result);
      results.push(result);
      await session.context.close();
    }
  } finally {
    await browser.close();
  }
  return results;
}

export function formatLimits(results: readonly LimitResult[]): string {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.ok ? 'ok  ' : 'FAIL'} limits ${result.id}（${result.field} maxLength ${result.maxLength}）`);
    for (const each of result.cases) {
      lines.push(`    ${each.ok ? 'ok  ' : 'FAIL'} ${each.name}（${each.units} 単位、期待 ${each.expect === 'accept' ? '通る' : '断る'}）: ${each.detail}`);
    }
    lines.push(`  元の値に戻した: ${result.restored ? 'はい' : 'いいえ'}`);
    lines.push(`  証拠: ${result.evidence}`);
  }
  return lines.join('\n');
}
