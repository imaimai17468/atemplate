/**
 * エージェント向けの文を、効果を測らずに変更できないようにする（#19）。
 *
 * 対象はディレクトリで判定する: skills/、template/atemplate/rules/、AGENTS.md、CLAUDE.md。
 * 測定は evals/src/prose.ts --compare が行い、結果を内容のハッシュ名でキャッシュに保存する。
 *
 *   node tools/guidance-gate.ts pre-push                      # .githooks/pre-push から。標準入力は git の pre-push の形式
 *   node tools/guidance-gate.ts pr --base <sha> --head <sha> --body-file <file>   # CI から
 */
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

export const GUIDANCE_PATHS = ['skills', 'template/atemplate/rules', 'AGENTS.md', 'CLAUDE.md'] as const;

export const CACHE = path.join(process.env.ATEMPLATE_CACHE ?? path.join(homedir(), '.cache', 'atemplate'), 'guidance');

const MEASURE = 'node evals/src/prose.ts --compare';

function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();
}

export function touchesGuidance(repo: string, base: string, head: string): boolean {
  return git(repo, 'diff', '--name-only', base, head, '--', ...GUIDANCE_PATHS) !== '';
}

/** 対象のファイルのパスと blob の一覧から作るハッシュ。対象以外の変更では変わらない。 */
export function guidanceHash(repo: string, ref: string): string {
  const tree = git(repo, 'ls-tree', '-r', ref, '--', ...GUIDANCE_PATHS);
  return createHash('sha256').update(tree).digest('hex').slice(0, 16);
}

/**
 * ok: 変更したファイルを読んだ課題で、main より悪化していない。
 * unmeasured: どの書く課題も変更したファイルを読まず、書く課題では測れなかった（アプリの課題は悪化していない）。
 * regressed: 悪化した。判定の規則は evals/README.md の「判定の規則」。
 */
export type Verdict = 'ok' | 'unmeasured' | 'regressed';

export interface Result {
  readonly verdict: Verdict;
  readonly summary: string;
}

export function record(cache: string, hash: string, result: Result): void {
  mkdirSync(cache, { recursive: true });
  writeFileSync(path.join(cache, `${hash}.json`), `${JSON.stringify(result, null, 2)}\n`);
}

function load(cache: string, hash: string): Result | null {
  const file = path.join(cache, `${hash}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Result) : null;
}

export const markBlock = (hash: string, verdict: Exclude<Verdict, 'regressed'> = 'ok'): string => `<!-- guidance-eval hash=${hash} verdict=${verdict} -->`;

export interface Check {
  readonly ok: boolean;
  readonly message: string;
}

export function checkPush(repo: string, base: string, head: string, cache = CACHE): Check {
  if (!touchesGuidance(repo, base, head)) return { ok: true, message: '' };
  const hash = guidanceHash(repo, head);
  const result = load(cache, hash);
  if (result === null) {
    return {
      ok: false,
      message: [
        `エージェント向けの文（${GUIDANCE_PATHS.join('、')}）が変更されています。`,
        `この内容（${hash}）の測定結果がありません。次を実行してから push してください。`,
        `  ${MEASURE}`,
      ].join('\n'),
    };
  }
  if (result.verdict === 'regressed') {
    return { ok: false, message: `この内容（${hash}）は main より測定結果が悪化しています。\n${result.summary}\n変更を見直してください。` };
  }
  return {
    ok: true,
    message: ['測定結果を確認しました。次のブロックを PR の説明に貼ってください。', '', markBlock(hash, result.verdict), result.summary].join('\n'),
  };
}

export function checkBody(repo: string, base: string, head: string, body: string): Check {
  if (!touchesGuidance(repo, base, head)) return { ok: true, message: 'エージェント向けの文の変更なし' };
  const hash = guidanceHash(repo, head);
  if (body.includes(markBlock(hash, 'ok'))) return { ok: true, message: `測定結果あり（${hash}）` };
  if (body.includes(markBlock(hash, 'unmeasured'))) return { ok: true, message: `測定結果あり（${hash}）。書く課題は変更したファイルを読まず、測れていない` };
  return {
    ok: false,
    message: `エージェント向けの文が変更されていますが、PR の説明に内容 ${hash} の測定結果がありません。手元で ${MEASURE} を実行し、出力されたブロックを PR の説明に貼ってください。`,
  };
}

function prePush(repo: string): Check {
  const lines = readFileSync(0, 'utf8').split('\n').filter((line) => line.trim() !== '');
  const zero = /^0+$/;
  let base: string;
  try {
    base = git(repo, 'rev-parse', 'origin/main');
  } catch {
    return { ok: true, message: 'origin/main が無いため確認しない' };
  }
  const messages: string[] = [];
  for (const line of lines) {
    const [, localSha] = line.split(' ');
    if (localSha === undefined || zero.test(localSha)) continue;
    const check = checkPush(repo, git(repo, 'merge-base', base, localSha), localSha);
    if (!check.ok) return check;
    if (check.message !== '') messages.push(check.message);
  }
  return { ok: true, message: messages.join('\n') };
}

function main(): number {
  const repo = git(process.cwd(), 'rev-parse', '--show-toplevel');
  const [mode, ...rest] = process.argv.slice(2);
  let check: Check;
  if (mode === 'pre-push') {
    check = prePush(repo);
  } else if (mode === 'pr') {
    const { values } = parseArgs({ args: rest, options: { base: { type: 'string' }, head: { type: 'string' }, 'body-file': { type: 'string' } } });
    if (values.base === undefined || values.head === undefined || values['body-file'] === undefined) throw new Error('--base、--head、--body-file が必要');
    check = checkBody(repo, values.base, values.head, readFileSync(values['body-file'], 'utf8'));
  } else {
    throw new Error('使い方: guidance-gate.ts pre-push | pr --base <sha> --head <sha> --body-file <file>');
  }
  if (check.message !== '') (check.ok ? console.log : console.error)(check.message);
  return check.ok ? 0 : 1;
}

if (import.meta.main) process.exitCode = main();
