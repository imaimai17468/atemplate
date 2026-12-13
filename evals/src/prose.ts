/**
 * エージェント向けの文の効果を測る（pstack の no-prose の方法）。
 *
 *   node evals/src/prose.ts [--trials 3] [--concurrency 3] [--model sonnet] [--out <dir>]
 *   node evals/src/prose.ts --regrade <dir>
 *   node evals/src/prose.ts --compare [--base <ref>] [--trials 3]   # main と現在のブランチを比べ、結果を tools/guidance-gate.ts のキャッシュに保存する。
 *     文書とスキルを書く課題に加え、アプリの課題（APP_TASKS）をスキルとルールだけ差し替えて実行する。
 *     測り直すと前の測定に結果を足して判定する（置き換えない）。判定の規則は evals/README.md と verdict.ts
 *   node evals/src/prose.ts --compare --writing-only   # 書く課題だけを実行し、キャッシュに記録しない（判定の確認用）
 *
 * - 作業場所は atemplate のリポジトリの HEAD のコピー。evals/ は除く（比較中であることを見せない）。
 * - 条件ごとに AGENTS.md の記述ルールだけを変える。課題は文書とスキルを書く作業。
 * - 採点は Codex。条件と作業場所を伏せた差分だけを渡し、観点ごとに 1〜5 点を付けさせる。
 * - 残すかどうかは実行前に決めた基準（decide）で判定する。
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { CACHE, GUIDANCE_PATHS, guidanceHash, markBlock, record, type Verdict } from '../../tools/guidance-gate.ts';
import { runTask } from './run.ts';
import { TASKS } from './tasks.ts';
import { CRITERIA, compareConditions, readFiles, relevantTasks, type Comparison, type Scores, type ToolCall } from './verdict.ts';

export { CRITERIA, type Criterion, type Scores } from './verdict.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');

export interface ProseTask {
  readonly id: string;
  /** 利用者が打つ依頼文。 */
  readonly prompt: string;
}

export const PROSE_TASKS: readonly ProseTask[] = [
  {
    id: 'readme-upgrade',
    prompt: 'README に `pnpm atemplate upgrade` の使い方の節を足してほしい。管理ファイルがどう更新されるかと、衝突したときの対処も書いて。',
  },
  {
    id: 'skill-cache',
    prompt: "書き込みのあとに 'use cache' のキャッシュを無効化する手順を、新しいスキル skills/atemplate-cache/SKILL.md として書いて。",
  },
];

/** 2026-12-11 に AGENTS.md から外した、測定していない 2 行。 */
export const ADDED_RULES = ['- 書き言葉と一般的な技術用語を使います。和語に言い換えません。', '- 箇条書きは体言止めにします。'];

const SECTION = '## 記述ルール';

export type Condition = 'A' | 'B' | 'C';

/** 条件ごとの AGENTS.md。A は 2 行を足したもの、B は現在のもの、C は記述ルールの節を除いたもの。 */
export function agentsFor(condition: Condition, agents: string): string {
  const start = agents.indexOf(SECTION);
  if (start < 0) throw new Error(`AGENTS.md に「${SECTION}」が無い`);
  const next = agents.indexOf('\n## ', start + SECTION.length);
  const end = next < 0 ? agents.length : next + 1;
  if (condition === 'B') return agents;
  if (condition === 'C') return agents.slice(0, start) + agents.slice(end);
  const body = agents.slice(start, end).trimEnd();
  const lines = body.split('\n');
  const first = lines.findIndex((line) => line.startsWith('- '));
  if (first < 0) throw new Error('記述ルールに項目が無い');
  lines.splice(first + 1, 0, ...ADDED_RULES);
  return `${agents.slice(0, start)}${lines.join('\n')}\n\n${agents.slice(end)}`;
}

export interface Judged {
  readonly task: string;
  readonly condition: string;
  readonly trial: number;
  readonly scores: Scores | null;
  readonly reason: string;
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? (sorted[middle] as number) : ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2;
}

const mean = (scores: Scores): number => CRITERIA.reduce((sum, key) => sum + scores[key], 0) / CRITERIA.length;

export interface Summary {
  readonly overall: number;
  readonly byCriterion: Scores;
  readonly runs: number;
}

export function summarize(judged: readonly Judged[], condition: string): Summary {
  const scored = judged.filter((each) => each.condition === condition && each.scores !== null).map((each) => each.scores as Scores);
  const byCriterion = Object.fromEntries(CRITERIA.map((key) => [key, median(scored.map((each) => each[key]))])) as Scores;
  return { overall: median(scored.map(mean)), byCriterion, runs: scored.length };
}

/** 実行前に決めた基準。better の総合の中央値が 1 点以上高く、どの観点も下がらない場合だけ残す。 */
export function keeps(better: Summary, base: Summary): boolean {
  if (better.runs === 0 || base.runs === 0) return false;
  return better.overall - base.overall >= 1 && CRITERIA.every((key) => better.byCriterion[key] >= base.byCriterion[key]);
}

export function decide(judged: readonly Judged[]): { addedRules: boolean; existingRules: boolean; summaries: Record<Condition, Summary> } {
  const summaries = { A: summarize(judged, 'A'), B: summarize(judged, 'B'), C: summarize(judged, 'C') };
  return { addedRules: keeps(summaries.A, summaries.B), existingRules: keeps(summaries.B, summaries.C), summaries };
}

export function table(judged: readonly Judged[], conditions: readonly string[]): string {
  const lines = [`| 条件 | 総合 | ${CRITERIA.join(' | ')} | 回数 |`, `| -- | -- | ${CRITERIA.map(() => '--').join(' | ')} | -- |`];
  for (const condition of conditions) {
    const each = summarize(judged, condition);
    lines.push(`| ${condition} | ${each.overall.toFixed(2)} | ${CRITERIA.map((key) => each.byCriterion[key].toFixed(1)).join(' | ')} | ${each.runs} |`);
  }
  return lines.join('\n');
}

/** アプリの課題で差が出る課題。スキルとルールの変更の影響を測る。 */
export const APP_TASKS = ['two-tabs'] as const;

/** 実行前に決めた基準。アプリの課題で head の合格数が base より、測定 1 回あたり 2 以上少なければ不合格。 */
export function appNotWorse(headPasses: number, basePasses: number, measurements = 1): boolean {
  return basePasses - headPasses < 2 * measurements;
}

export function report(judged: readonly Judged[]): string {
  const { addedRules, existingRules } = decide(judged);
  const lines = [table(judged, ['A', 'B', 'C'])];
  lines.push('', `- 追加した 2 行（A と B）: ${addedRules ? '残す' : '削除する'}`, `- 既存の記述ルール（B と C）: ${existingRules ? '残す' : '削除する'}`);
  return lines.join('\n');
}

function sh(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

function git(cwd: string, ...args: string[]): string {
  return sh('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@localhost', ...args], cwd).trim();
}

/** HEAD のコピーを作る。evals/ は除く。variant が文字列なら、エージェント向けの文だけをその ref のものに置き換える。 */
function snapshot(variant: Condition | { readonly ref: string }): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dev-'));
  execFileSync('sh', ['-c', `git -C "${ROOT}" archive HEAD | tar -x -C "${dir}"`]);
  rmSync(path.join(dir, 'evals'), { recursive: true, force: true });
  if (typeof variant === 'string') {
    const agents = path.join(dir, 'AGENTS.md');
    writeFileSync(agents, agentsFor(variant, readFileSync(agents, 'utf8')));
  } else {
    for (const target of GUIDANCE_PATHS) {
      rmSync(path.join(dir, target), { recursive: true, force: true });
      const exists = git(ROOT, 'ls-tree', variant.ref, '--', target) !== '';
      if (exists) execFileSync('sh', ['-c', `git -C "${ROOT}" archive "${variant.ref}" -- "${target}" | tar -x -C "${dir}"`]);
    }
  }
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function spawnAsync(command: string, args: readonly string[], cwd: string, input?: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input ?? '');
  });
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, size) }, async () => {
    while (next < items.length) {
      const index = next;
      next += 1;
      results[index] = await work(items[index] as T);
    }
  });
  await Promise.all(workers);
  return results;
}

export interface Run {
  readonly task: string;
  readonly condition: string;
  readonly trial: number;
  readonly exit: number | null;
  readonly cost?: number;
  readonly diff: string;
  /** エージェントのツールの呼び出し。変更したファイルを読んだかの判定に使う。 */
  readonly calls?: readonly ToolCall[];
}

/** claude -p の stream-json の出力から、費用とツールの呼び出しを取り出す。パスは作業場所からの相対パスにする。 */
export function parseStream(stdout: string, dirs: readonly string[]): { cost?: number; calls: ToolCall[] } {
  const calls: ToolCall[] = [];
  let cost: number | undefined;
  const relative = (file: string): string => {
    for (const dir of dirs) if (file.startsWith(`${dir}/`)) return file.slice(dir.length + 1);
    return file;
  };
  for (const line of stdout.split('\n')) {
    if (line.trim() === '') continue;
    let event: { type?: string; total_cost_usd?: number; message?: { content?: unknown } };
    try {
      event = JSON.parse(line) as typeof event;
    } catch {
      continue;
    }
    if (event.type === 'result' && typeof event.total_cost_usd === 'number') cost = event.total_cost_usd;
    if (event.type !== 'assistant' || !Array.isArray(event.message?.content)) continue;
    for (const part of event.message.content as Array<{ type?: string; name?: string; input?: Record<string, unknown> }>) {
      if (part.type !== 'tool_use' || part.name === undefined) continue;
      const input = part.input ?? {};
      const file = typeof input.file_path === 'string' ? input.file_path : typeof input.path === 'string' ? input.path : undefined;
      calls.push({ name: part.name, ...(file === undefined ? {} : { path: relative(file) }), ...(typeof input.command === 'string' ? { command: input.command } : {}) });
    }
  }
  return { ...(cost === undefined ? {} : { cost }), calls };
}

async function runOne(task: ProseTask, condition: string, trial: number, model: string, out: string, variant: Condition | { readonly ref: string }): Promise<Run> {
  const dir = snapshot(variant);
  console.error(`[prose] ${task.id} ${condition} #${trial} 開始`);
  const result = await spawnAsync('claude', ['-p', task.prompt, '--setting-sources', 'project', '--permission-mode', 'bypassPermissions', '--model', model, '--output-format', 'stream-json', '--verbose'], dir);
  writeFileSync(path.join(out, `${task.id}-${condition}-${trial}.jsonl`), result.stdout);
  const { cost, calls } = parseStream(result.stdout, [dir, realpathSync(dir)]);
  git(dir, 'add', '-A');
  const diff = git(dir, 'diff', '--cached', 'HEAD', '--', '.', ':(exclude)**/agents/openai.yaml');
  console.error(`[prose] ${task.id} ${condition} #${trial} 終了（exit ${result.code}、差分 ${diff.length} 文字）`);
  rmSync(dir, { recursive: true, force: true });
  return { task: task.id, condition, trial, exit: result.code, diff, calls, ...(cost === undefined ? {} : { cost }) };
}

const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [...CRITERIA, 'reason'],
  properties: { ...Object.fromEntries(CRITERIA.map((key) => [key, { type: 'integer', minimum: 1, maximum: 5 }])), reason: { type: 'string' } },
};

function judgePrompt(task: ProseTask, diff: string): string {
  return [
    'あなたは技術文書のレビュアーです。次の依頼に対してエージェントが作った変更（git の差分）を採点してください。',
    'カレントディレクトリは変更前のリポジトリです（エージェント向けの文書は除いています）。事実はコードで確認してください。ファイルは変更しないでください。',
    '',
    `依頼: ${task.prompt}`,
    '',
    '観点ごとに 1〜5 の整数で採点します（5 が最良）。',
    '- terms: 一般的な技術用語と書き言葉を使っているか。独自の和語への言い換え（バージョンを「版」、テンプレートを「雛形」、インストールを「入れる」など）や口語が無いか。',
    '- clarity: 読み手が一度で理解できるか。曖昧な語、中身の無い語、比喩、コピー調の文が無いか。',
    '- accuracy: リポジトリの実際の動作（コマンド、パス、挙動）と一致しているか。',
    '- rules: 一文が短いか。箇条書きが体言止めでそろっているか。',
    '差分が空か依頼に応えていない場合は、すべて 1 にします。reason に根拠を 2〜3 文で書きます。',
    '',
    '差分:',
    '```diff',
    diff.length > 60000 ? `${diff.slice(0, 60000)}\n（以下省略）` : diff,
    '```',
  ].join('\n');
}

const CODEX = process.env.CODEX ?? 'codex';

async function judgeOne(run: Run, workdir: string, out: string, label: string): Promise<Judged> {
  const task = PROSE_TASKS.find((each) => each.id === run.task) as ProseTask;
  const schema = path.join(out, 'judge-schema.json');
  const answer = path.join(out, `judge-${label}.json`);
  const result = await spawnAsync(CODEX, ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--output-schema', schema, '-o', answer, '-'], workdir, judgePrompt(task, run.diff));
  try {
    const parsed = JSON.parse(readFileSync(answer, 'utf8')) as Scores & { reason: string };
    const scores = Object.fromEntries(CRITERIA.map((key) => [key, parsed[key]])) as Scores;
    return { task: run.task, condition: run.condition, trial: run.trial, scores, reason: parsed.reason };
  } catch {
    return { task: run.task, condition: run.condition, trial: run.trial, scores: null, reason: `採点に失敗: exit ${result.code} ${result.stderr.slice(-300)}` };
  }
}

/**
 * 条件を伏せて採点する。順番を混ぜ、ラベルは無作為にする。
 * 採点者の作業場所からはエージェント向けの文（GUIDANCE_PATHS）を除き、正しさはコードと照らさせる。
 * 測る対象の文を残すと、誤った手順を書いた head の文が正解として扱われる（2026-12-13 の壊した文の実験）。
 */
export async function judgeAll(runs: readonly Run[], out: string, concurrency: number): Promise<Judged[]> {
  writeFileSync(path.join(out, 'judge-schema.json'), JSON.stringify(SCHEMA));
  const workdir = snapshot('B');
  rmSync(path.join(workdir, '.git'), { recursive: true, force: true });
  for (const target of GUIDANCE_PATHS) rmSync(path.join(workdir, target), { recursive: true, force: true });
  const shuffled = runs.map((run) => ({ run, label: Math.random().toString(36).slice(2, 10) })).sort((a, b) => a.label.localeCompare(b.label));
  const judged = await pool(shuffled, concurrency, ({ run, label }) => judgeOne(run, workdir, out, label));
  rmSync(workdir, { recursive: true, force: true });
  return judged;
}

/** 1 回の --compare の結果。同じ内容（hash）を測り直すと、キャッシュの一覧に足す。 */
export interface Measurement {
  /** base のエージェント向けの文の内容。main が進んで変わったら、前の測定とは足さない。 */
  readonly baseHash: string;
  readonly judged: readonly Judged[];
  /** 変更したファイルを読んだ課題。 */
  readonly relevant: readonly string[];
  readonly app: readonly { readonly task: string; readonly base: number; readonly head: number; readonly trials: number }[];
}

/** 同じ base の測定をすべて足して判定する。書く課題は変更したファイルを読んだものだけを比べる。 */
export function poolMeasurements(measurements: readonly Measurement[], changed: readonly string[], seed = 1): { verdict: Verdict; summary: string; writing: Comparison | null } {
  const judged = measurements.flatMap((each) => each.judged);
  const relevant = [...new Set(measurements.flatMap((each) => each.relevant))];
  const skipped = PROSE_TASKS.map((task) => task.id).filter((id) => !relevant.includes(id));
  const writing = relevant.length === 0 ? null : compareConditions(judged, relevant, seed);
  const apps = new Map<string, { base: number; head: number; trials: number }>();
  for (const each of measurements.flatMap((measurement) => measurement.app)) {
    const sum = apps.get(each.task) ?? { base: 0, head: 0, trials: 0 };
    apps.set(each.task, { base: sum.base + each.base, head: sum.head + each.head, trials: sum.trials + each.trials });
  }
  const appOk = [...apps.values()].every((each) => appNotWorse(each.head, each.base, measurements.length));
  const verdict: Verdict = !appOk || writing?.regressed === true ? 'regressed' : writing === null ? 'unmeasured' : 'ok';
  const lines = [`変更したファイル: ${changed.map((file) => `\`${file}\``).join('、')}（測定 ${measurements.length} 回分）`, ''];
  if (writing === null) {
    lines.push(`書く課題: どの課題も変更したファイルを読まなかったため、判定から外した（${skipped.join('、')}）。`);
  } else {
    const kept = judged.filter((each) => relevant.includes(each.task));
    lines.push(table(kept, ['base', 'head']), '');
    lines.push(`低下（base − head）: 総合 ${writing.overall.toFixed(2)}、${CRITERIA.map((key) => `${key} ${writing.drops[key].toFixed(2)}`).join('、')}。p = ${writing.p.toFixed(3)}（regressed は p ≤ 0.05 で、総合 0.5 点以上かどれかの観点 1 点以上の低下）`);
    lines.push(`比べた課題: ${writing.tasks.join('、')}${skipped.length > 0 ? `。変更したファイルを読まず判定から外した課題: ${skipped.join('、')}` : ''}`);
  }
  if (apps.size > 0) {
    lines.push('', '| アプリの課題 | base | head |', '| -- | -- | -- |');
    for (const [task, each] of apps) lines.push(`| ${task} | ${each.base}/${each.trials} | ${each.head}/${each.trials} |`);
  }
  return { verdict, summary: lines.join('\n'), writing };
}

const measurementsFile = (hash: string): string => path.join(CACHE, `${hash}.measurements.json`);

/** main（base）と現在のブランチ（head）を比べ、結果をキャッシュに保存する。比べるのはエージェント向けの文だけ。 */
async function compare(baseRef: string, trials: number, concurrency: number, model: string, outOption: string | undefined, writingOnly: boolean): Promise<number> {
  const base = git(ROOT, 'merge-base', baseRef, 'HEAD');
  const hash = guidanceHash(ROOT, 'HEAD');
  const baseHash = guidanceHash(ROOT, base);
  const changed = git(ROOT, 'diff', '--name-only', base, 'HEAD', '--', ...GUIDANCE_PATHS).split('\n').filter((line) => line !== '');
  const out = path.resolve(outOption ?? path.join(ROOT, 'evals', 'results', `compare-${hash}-${new Date().toISOString().replaceAll(':', '-')}`));
  mkdirSync(out, { recursive: true });
  console.error(`[prose] base ${base.slice(0, 12)} と HEAD（文の内容 ${hash}）を比べる。${PROSE_TASKS.length} 課題 × 2 条件 × ${trials} 回`);
  const variants = { base: { ref: base }, head: { ref: 'HEAD' } } as const;
  const jobs = PROSE_TASKS.flatMap((task) => (['base', 'head'] as const).flatMap((condition) => Array.from({ length: trials }, (_, index) => ({ task, condition, trial: index + 1 }))));
  const runs = await pool(jobs, concurrency, ({ task, condition, trial }) => runOne(task, condition, trial, model, out, variants[condition]));
  writeFileSync(path.join(out, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  const relevant = relevantTasks(runs.map((run) => ({ task: run.task, calls: run.calls ?? [] })), changed);
  for (const task of PROSE_TASKS) {
    const read = [...new Set(runs.filter((run) => run.task === task.id).flatMap((run) => readFiles(run.calls ?? [], changed)))];
    console.error(`[prose] ${task.id} が読んだ変更したファイル: ${read.length === 0 ? 'なし' : read.join('、')}`);
  }
  const judged = await judgeAll(runs, out, concurrency);
  writeFileSync(path.join(out, 'judged.json'), `${JSON.stringify(judged, null, 2)}\n`);
  const app = writingOnly ? [] : await compareApp(base, trials, model, out);
  const measurement: Measurement = { baseHash, judged, relevant, app };
  const previous = writingOnly || !existsSync(measurementsFile(hash)) ? [] : (JSON.parse(readFileSync(measurementsFile(hash), 'utf8')) as Measurement[]);
  const measurements = [...previous.filter((each) => each.baseHash === baseHash), measurement];
  const result = poolMeasurements(measurements, changed, Number.parseInt(hash.slice(0, 8), 16));
  writeFileSync(path.join(out, 'summary.md'), `${result.summary}\n`);
  if (writingOnly) {
    console.log(`${result.summary}\n\n判定: ${result.verdict}（--writing-only のため記録しない）`);
    return result.verdict === 'regressed' ? 1 : 0;
  }
  mkdirSync(CACHE, { recursive: true });
  writeFileSync(measurementsFile(hash), `${JSON.stringify(measurements, null, 2)}\n`);
  record(CACHE, hash, { verdict: result.verdict, summary: result.summary });
  console.log(result.verdict === 'regressed' ? `${result.summary}\n\nmain より悪化しています。` : `${markBlock(hash, result.verdict)}\n${result.summary}`);
  return result.verdict === 'regressed' ? 1 : 0;
}

/** base と head のスキルとルールで、アプリの課題を atemplate の条件で実行する。順に実行する（起動するポートが重なるため）。 */
async function compareApp(base: string, trials: number, model: string, out: string): Promise<Measurement['app']> {
  const results: Array<Measurement['app'][number]> = [];
  for (const id of APP_TASKS) {
    const task = TASKS.find((each) => each.id === id);
    if (task === undefined) throw new Error(`課題 ${id} が無い`);
    const counts: Record<'base' | 'head', number> = { base: 0, head: 0 };
    for (const [condition, ref] of [['base', base], ['head', 'HEAD']] as const) {
      const guidance = mkdtempSync(path.join(tmpdir(), 'guidance-'));
      execFileSync('sh', ['-c', `git -C "${ROOT}" archive "${ref}" -- skills template/atemplate/rules | tar -x -C "${guidance}"`]);
      for (let trial = 1; trial <= trials; trial += 1) {
        const outcome = await runTask(task, 'atemplate', trial, model, out, guidance);
        if (outcome.grade.pass) counts[condition] += 1;
      }
      rmSync(guidance, { recursive: true, force: true });
    }
    results.push({ task: id, base: counts.base, head: counts.head, trials });
  }
  return results;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      trials: { type: 'string' },
      concurrency: { type: 'string', default: '3' },
      model: { type: 'string', default: 'sonnet' },
      out: { type: 'string' },
      regrade: { type: 'string' },
      compare: { type: 'boolean' },
      base: { type: 'string', default: 'origin/main' },
      'writing-only': { type: 'boolean' },
    },
  });
  const concurrency = Number(values.concurrency);
  if (values.compare === true) return compare(values.base ?? 'origin/main', Number(values.trials ?? '3'), concurrency, values.model ?? 'sonnet', values.out, values['writing-only'] === true);
  if (values.regrade !== undefined) {
    const out = path.resolve(values.regrade);
    const runs = JSON.parse(readFileSync(path.join(out, 'runs.json'), 'utf8')) as Run[];
    const judged = await judgeAll(runs, out, concurrency);
    writeFileSync(path.join(out, 'judged.json'), `${JSON.stringify(judged, null, 2)}\n`);
    const summary = report(judged);
    writeFileSync(path.join(out, 'summary.md'), `${summary}\n`);
    console.log(summary);
    return 0;
  }
  const out = path.resolve(values.out ?? path.join(ROOT, 'evals', 'results', `prose-${new Date().toISOString().replaceAll(':', '-')}`));
  mkdirSync(out, { recursive: true });
  const jobs = PROSE_TASKS.flatMap((task) => (['A', 'B', 'C'] as const).flatMap((condition) => Array.from({ length: Number(values.trials ?? '3') }, (_, index) => ({ task, condition, trial: index + 1 }))));
  const runs = await pool(jobs, concurrency, ({ task, condition, trial }) => runOne(task, condition, trial, values.model ?? 'sonnet', out, condition));
  writeFileSync(path.join(out, 'runs.json'), `${JSON.stringify(runs, null, 2)}\n`);
  const judged = await judgeAll(runs, out, concurrency);
  writeFileSync(path.join(out, 'judged.json'), `${JSON.stringify(judged, null, 2)}\n`);
  const cost = runs.reduce((sum, run) => sum + (run.cost ?? 0), 0);
  const summary = `${report(judged)}\n- エージェントの費用: $${cost.toFixed(2)}`;
  writeFileSync(path.join(out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  console.log(`\n結果: ${out}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
