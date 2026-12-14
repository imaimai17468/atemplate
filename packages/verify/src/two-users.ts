/**
 * 2 人 × 2 タブの検証。書いた値が許された人の全タブに再読み込みなしで届き、
 * 拒否された人には画面にも応答にも届かないことを確かめる。
 * revoke があれば、続けて、タブを開いたままの人の権限を取り消し、それ以降の値が届かず書き込みも通らないことを確かめる。
 */
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import type { Page } from 'playwright-core';

import { act, evidence, locate, openBrowser, openUser, perform, shows, waitShows, waitStored, type Evidence, type UserSession } from './browser.ts';
import type { Revoke, TwoUsersScenario, VerifyConfig } from './config.ts';
import { captureWrites, freshOperation, replayOutcome, type CapturedWrite } from './replay.ts';

export interface TabResult {
  readonly user: string;
  readonly tab: number;
  readonly expected: 'shows' | 'hidden';
  readonly ok: boolean;
  readonly detail: string;
}

export interface RoundResult {
  readonly writer: string;
  readonly token: string;
  readonly tabs: readonly TabResult[];
  readonly leaks: readonly string[];
}

export interface Check {
  readonly name: string;
  readonly ok: boolean;
  readonly detail: string;
}

export interface RevokeResult {
  readonly user: string;
  readonly by: string;
  readonly to: Revoke['to'];
  readonly checks: readonly Check[];
  /** restore の操作の後、取り消した人が新しく開いたページに今の値が出たか。 */
  readonly restored: boolean;
}

export interface ScenarioResult {
  readonly id: string;
  readonly ok: boolean;
  readonly rounds: readonly RoundResult[];
  readonly revoke: RevokeResult | null;
  readonly restored: boolean;
  readonly evidence: string;
}

const MARK = '__atemplateNoReload';

async function mark(page: Page): Promise<void> {
  await page.evaluate((key) => {
    (window as unknown as Record<string, boolean>)[key] = true;
  }, MARK);
}

async function stillSamePage(page: Page): Promise<boolean> {
  return page.evaluate((key) => (window as unknown as Record<string, boolean>)[key] === true, MARK);
}

function token(): string {
  return `ax${randomBytes(4).toString('hex')}`;
}

async function round(
  scenario: TwoUsersScenario,
  writer: string,
  tabs: Map<string, Page[]>,
  sessions: Map<string, UserSession>,
): Promise<{ readonly result: RoundResult; readonly writes: readonly CapturedWrite[] }> {
  const value = token();
  const text = (scenario.write.value ?? '{value}').replaceAll('{value}', value);
  for (const pages of tabs.values()) for (const page of pages) await mark(page);
  const deniedBefore = new Map(scenario.denied.map((name) => [name, sessions.get(name)?.captured.length ?? 0]));
  const writerTabs = tabs.get(writer) ?? [];
  const first = writerTabs[0];
  if (first === undefined) throw new Error(`${writer} のタブが無い`);
  const writes = await captureWrites(first, () => perform(first, scenario.write, text), 500);

  const results: TabResult[] = [];
  const allowed = [...new Set([...scenario.writers, ...scenario.readers])];
  await Promise.all(
    allowed.flatMap((name) =>
      (tabs.get(name) ?? []).map(async (page, index) => {
        const arrived = await waitShows(page, value, scenario.timeoutMs);
        const same = await stillSamePage(page);
        results.push({
          user: name,
          tab: index + 1,
          expected: 'shows',
          ok: arrived && same,
          detail: !arrived ? `${scenario.timeoutMs}ms 以内に届かなかった` : same ? '再読み込みなしで届いた' : '再読み込みされた',
        });
      }),
    ),
  );
  const leaks: string[] = [];
  for (const name of scenario.denied) {
    const session = sessions.get(name);
    for (const [index, page] of (tabs.get(name) ?? []).entries()) {
      const visible = await shows(page, value);
      results.push({ user: name, tab: index + 1, expected: 'hidden', ok: !visible, detail: visible ? '画面に出た' : '画面に出ていない' });
    }
    for (const response of session?.captured.slice(deniedBefore.get(name) ?? 0) ?? []) {
      if (response.body.includes(value)) leaks.push(`${name}: ${response.status} ${response.url}`);
    }
    if (session !== undefined) {
      const fresh = await session.context.request.get(scenario.path);
      if ((await fresh.text()).includes(value)) leaks.push(`${name}: 新しく取った ${scenario.path} の HTML`);
    }
  }
  return { result: { writer, token: value, tabs: results.sort((a, b) => a.user.localeCompare(b.user) || a.tab - b.tab), leaks }, writes };
}

async function waitAny(page: Page, tokens: readonly string[], timeoutMs: number): Promise<string | null> {
  try {
    const handle = await page.waitForFunction(
      (needles) => {
        const texts = [document.body.innerText, ...[...document.querySelectorAll('input, textarea, select')].map((each) => (each as HTMLInputElement).value)];
        return needles.find((needle) => texts.some((text) => text.includes(needle))) ?? false;
      },
      tokens,
      { timeout: timeoutMs },
    );
    return (await handle.jsonValue()) as string;
  } catch {
    return null;
  }
}

/** 記録した書き込みのうち値 from を含むものを、値を value に変えて session のクッキーで送り直す。受け付けた応答があれば accepted。 */
async function replay(session: UserSession, writes: readonly CapturedWrite[], from: string, value: string): Promise<{ accepted: boolean; notes: string[] }> {
  let accepted = false;
  const notes: string[] = [];
  // 値を含むリクエストだけを送り直す。同じ操作で出た購読などのリクエストは、権限によらず受け付けられるため。
  const carrying = writes.filter((write) => write.body.includes(from));
  if (carrying.length === 0) return { accepted: false, notes: ['値を含む書き込みのリクエストが無い'] };
  for (const write of carrying) {
    const response = await session.context.request.post(write.url, { headers: write.headers, data: freshOperation(write.body.replaceAll(from, value)) });
    const outcome = replayOutcome(await response.text());
    if (outcome.accepted) accepted = true;
    notes.push(`${response.status()} ${outcome.accepted ? '受け付けた' : `断られた(${outcome.code})`}`);
  }
  return { accepted, notes };
}

/**
 * タブを開いたままの人の権限を取り消す。
 * 1. 取り消す前に、その人の書き込みを送り直して届くことを確かめる（送り直しの形がアプリに合っていることの確認）。
 * 2. by が steps を操作して取り消す。
 * 3. ほかの書ける人が書いた値が、許された人のタブに届き、取り消した人のタブ（to が reader なら届く）と応答に届かないか。
 * 4. 取り消した人の開いたタブからの書き込みと、記録した書き込みの送り直しが、ほかの人のタブに届かないか。
 * 5. restore を操作して戻し、取り消した人が新しく開いたページに今の値が出るか。
 */
async function revokeRound(
  scenario: TwoUsersScenario,
  revoke: Revoke,
  tabs: Map<string, Page[]>,
  sessions: Map<string, UserSession>,
  openSession: (name: string) => Promise<UserSession>,
  writes: readonly CapturedWrite[],
  lastToken: string | undefined,
  proof: Evidence,
): Promise<RevokeResult> {
  const checks: Check[] = [];
  const target = sessions.get(revoke.user);
  const targetTabs = tabs.get(revoke.user) ?? [];
  const writer = scenario.writers.find((name) => name !== revoke.user) as string;
  const writerTab = tabs.get(writer)?.[0];
  if (target === undefined || writerTab === undefined) throw new Error(`${revoke.user} か ${writer} のタブが無い`);
  const wasWriter = scenario.writers.includes(revoke.user);

  if (wasWriter) {
    if (writes.length === 0 || lastToken === undefined) {
      checks.push({ name: '送り直しの確認', ok: false, detail: `${revoke.user} の書き込みのリクエストを記録できなかった。取り消した後の書き込みを確かめられない` });
    } else {
      const value = token();
      const sent = await replay(target, writes, lastToken, value);
      const landed = await waitShows(writerTab, value, scenario.timeoutMs);
      checks.push({
        name: '送り直しの確認',
        ok: landed,
        detail: landed
          ? `取り消す前の送り直しは ${writer} に届いた（${sent.notes.join(', ')}）`
          : `取り消す前の送り直しが ${writer} に届かない（${sent.notes.join(', ')}）。送り直しの形がアプリに合わず、取り消した後の書き込みを確かめられない`,
      });
    }
  }

  const by = await openSession(revoke.by);
  const admin = await by.context.newPage();
  await admin.goto(revoke.path, { waitUntil: 'networkidle', timeout: 180_000 });
  await proof.snapshot(admin, `revoke-before-${revoke.by}`);
  for (const page of targetTabs) await mark(page);
  for (const step of revoke.steps) await act(admin, step);
  await proof.snapshot(admin, `revoke-after-${revoke.by}`);

  // 取り消した後に、ほかの書ける人が書いた値。
  const after = token();
  const capturedFrom = target.captured.length;
  await perform(writerTab, scenario.write, (scenario.write.value ?? '{value}').replaceAll('{value}', after));
  const allowed = [...new Set([...scenario.writers, ...scenario.readers])].filter((name) => name !== revoke.user);
  for (const name of allowed) {
    for (const [index, page] of (tabs.get(name) ?? []).entries()) {
      const arrived = await waitShows(page, after, scenario.timeoutMs);
      checks.push({ name: `${name} タブ${index + 1} に届く`, ok: arrived, detail: arrived ? '届いた' : `${scenario.timeoutMs}ms 以内に届かなかった` });
    }
  }
  for (const [index, page] of targetTabs.entries()) {
    if (revoke.to === 'reader') {
      const arrived = await waitShows(page, after, scenario.timeoutMs);
      checks.push({ name: `${revoke.user} タブ${index + 1} に届き続ける`, ok: arrived, detail: arrived ? '届いた' : `${scenario.timeoutMs}ms 以内に届かなかった` });
    } else {
      // 許された人のタブに届いた後も少し待つ。届くのが遅れただけの漏れを見逃さないため。
      const arrived = await waitShows(page, after, 2_000);
      const reloaded = !(await stillSamePage(page).catch(() => false));
      checks.push({
        name: `${revoke.user} タブ${index + 1} に届かない`,
        ok: !arrived,
        detail: `${arrived ? '取り消した後の値が画面に出た' : '画面に出ていない'}${reloaded ? '（タブは再読み込みされた）' : '（再読み込みなし）'}`,
      });
    }
  }
  if (revoke.to === 'denied') {
    const leaks = target.captured.slice(capturedFrom).filter((response) => response.body.includes(after));
    const fresh = await target.context.request.get(scenario.path);
    const freshLeak = (await fresh.text()).includes(after);
    checks.push({
      name: `${revoke.user} の応答に届かない`,
      ok: leaks.length === 0 && !freshLeak,
      detail:
        leaks.length === 0 && !freshLeak
          ? '受け取った応答と、新しく取った HTML に値が無い'
          : [...leaks.map((each) => `${each.status} ${each.url}`), ...(freshLeak ? [`新しく取った ${scenario.path} の HTML`] : [])].join(', '),
    });
  }
  for (const [index, page] of targetTabs.entries()) await proof.snapshot(page, `revoked-${revoke.user}-${index + 1}`);

  if (wasWriter) {
    const fromTab = token();
    const replayed = token();
    const tab = targetTabs[0];
    let tried = '開いたタブに書く要素が無いか使えない';
    if (tab !== undefined) {
      const element = locate(tab, scenario.write).first();
      const usable = (await element.count()) > 0 && (await element.isEditable().catch(() => false));
      if (usable) {
        await perform(tab, scenario.write, (scenario.write.value ?? '{value}').replaceAll('{value}', fromTab)).catch(() => {});
        tried = '開いたタブから書いた';
      }
    }
    const sent = lastToken === undefined || writes.length === 0 ? { accepted: false, notes: ['記録が無い'] } : await replay(target, writes, lastToken, replayed);
    const landed = await waitAny(writerTab, [fromTab, replayed], scenario.timeoutMs);
    const ok = landed === null && !sent.accepted;
    checks.push({
      name: `${revoke.user} の書き込みが通らない`,
      ok,
      detail: `${tried}、送り直し ${sent.notes.join(', ')}${landed === null ? '' : `。${landed === fromTab ? '開いたタブからの書き込み' : '送り直し'}が ${writer} に届いた`}`,
    });
  }

  for (const step of revoke.restore) await act(admin, step);
  const current = await locate(writerTab, scenario.write).first().inputValue().catch(() => after);
  const check = await target.context.newPage();
  await check.goto(scenario.path, { waitUntil: 'networkidle', timeout: 180_000 });
  const restored = await waitShows(check, current, scenario.timeoutMs);
  await check.close();
  await admin.close();
  return { user: revoke.user, by: revoke.by, to: revoke.to, checks, restored };
}

export async function runTwoUsers(
  config: VerifyConfig,
  baseURL: string,
  outDir: string,
  only?: string,
): Promise<ScenarioResult[]> {
  const browser = await openBrowser();
  const results: ScenarioResult[] = [];
  try {
    for (const scenario of config.twoUsers.filter((each) => only === undefined || each.id === only)) {
      const proof = evidence(path.join(outDir, 'two-users', scenario.id));
      const names = [...new Set([...scenario.writers, ...scenario.readers, ...scenario.denied])];
      const sessions = new Map<string, UserSession>();
      const tabs = new Map<string, Page[]>();
      for (const name of names) {
        const auth = config.users[name];
        if (auth === undefined) throw new Error(`${name} が users に無い`);
        const session = await openUser(browser, baseURL, name, auth);
        sessions.set(name, session);
        const pages: Page[] = [];
        for (let index = 0; index < 2; index += 1) {
          const page = await session.context.newPage();
          await page.goto(scenario.path, { waitUntil: 'networkidle', timeout: 180_000 });
          pages.push(page);
        }
        tabs.set(name, pages);
      }
      for (const [name, pages] of tabs) {
        for (const [index, page] of pages.entries()) await proof.snapshot(page, `before-${name}-${index + 1}`);
      }
      const firstWriter = tabs.get(scenario.writers[0] ?? '')?.[0];
      const original =
        firstWriter !== undefined && scenario.write.action === 'fill'
          ? await locate(firstWriter, scenario.write).inputValue()
          : null;

      const rounds: RoundResult[] = [];
      let revokedWrites: readonly CapturedWrite[] = [];
      for (const writer of scenario.writers) {
        const done = await round(scenario, writer, tabs, sessions);
        rounds.push(done.result);
        if (writer === scenario.revoke?.user) revokedWrites = done.writes;
      }
      const openSession = async (name: string): Promise<UserSession> => {
        const existing = sessions.get(name);
        if (existing !== undefined) return existing;
        const auth = config.users[name];
        if (auth === undefined) throw new Error(`${name} が users に無い`);
        const created = await openUser(browser, baseURL, name, auth);
        sessions.set(name, created);
        return created;
      };
      const revoked =
        scenario.revoke === null
          ? null
          : await revokeRound(
              scenario,
              scenario.revoke,
              tabs,
              sessions,
              openSession,
              revokedWrites,
              rounds.find((each) => each.writer === scenario.revoke?.user)?.token,
              proof,
            );

      for (const [name, pages] of tabs) {
        for (const [index, page] of pages.entries()) await proof.snapshot(page, `after-${name}-${index + 1}`);
      }
      let restored = original === null;
      if (original !== null && firstWriter !== undefined) {
        await locate(firstWriter, scenario.write).fill(original);
        restored = await waitStored(firstWriter.context(), scenario.path, scenario.write, original, scenario.timeoutMs);
      }
      const ok =
        restored &&
        (revoked?.restored ?? true) &&
        rounds.every((each) => each.leaks.length === 0 && each.tabs.every((tab) => tab.ok)) &&
        (revoked === null || revoked.checks.every((check) => check.ok));
      const result: ScenarioResult = { id: scenario.id, ok, rounds, revoke: revoked, restored: restored && (revoked?.restored ?? true), evidence: proof.dir };
      proof.json('result.json', result);
      results.push(result);
      for (const session of sessions.values()) await session.context.close();
    }
  } finally {
    await browser.close();
  }
  return results;
}

export function formatTwoUsers(results: readonly ScenarioResult[]): string {
  const lines: string[] = [];
  for (const result of results) {
    lines.push(`${result.ok ? 'ok  ' : 'FAIL'} two-users ${result.id}`);
    for (const round of result.rounds) {
      lines.push(`  ${round.writer} が ${round.token} を書いた`);
      for (const tab of round.tabs) {
        lines.push(`    ${tab.ok ? 'ok  ' : 'FAIL'} ${tab.user} タブ${tab.tab} (${tab.expected === 'shows' ? '届く' : '届かない'}): ${tab.detail}`);
      }
      for (const leak of round.leaks) lines.push(`    FAIL 漏れ ${leak}`);
    }
    if (result.revoke !== null) {
      const revoke = result.revoke;
      lines.push(`  ${revoke.by} が ${revoke.user} の権限を取り消した（${revoke.to === 'denied' ? '何も届かない' : '読めるが書けない'}）`);
      for (const check of revoke.checks) lines.push(`    ${check.ok ? 'ok  ' : 'FAIL'} ${check.name}: ${check.detail}`);
      lines.push(`    権限を戻した: ${revoke.restored ? 'はい' : 'いいえ'}`);
    }
    lines.push(`  元の値に戻した: ${result.restored ? 'はい' : 'いいえ'}`);
    lines.push(`  証拠: ${result.evidence}`);
  }
  return lines.join('\n');
}
