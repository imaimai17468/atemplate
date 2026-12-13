/**
 * Next.js 公式の agent evals（vercel/next.js の evals/evals）の課題で、atemplate のルールの効果を測る（#25）。
 *
 *   node evals/src/nextjs.ts [--tasks a,b] [--trials 2] [--concurrency 3] [--model sonnet] [--out <dir>]
 *   node evals/src/nextjs.ts --regrade <dir>
 *
 * 公式のハーネス（@vercel/agent-eval）は Docker か Vercel Sandbox と API キーを必要とする。
 * ここでは同じ課題を手元で実行する。
 * - 課題のディレクトリを一時ディレクトリに複製し、EVAL.ts を隠して PROMPT.md をエージェントに渡す。
 * - 条件は none（ルールなし）と rules（template/atemplate/rules/app.md を .claude/rules/ に配置）。
 * - 採点は EVAL.ts を vitest で実行する。`@vercel/agent-eval/eval` の toSatisfyCriterion は Codex が判定する。
 * - next は公開結果と同じ 16.5.1 に固定する。
 */
import { execFileSync, spawn } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CACHE = path.join(process.env.ATEMPLATE_CACHE ?? path.join(homedir(), '.cache', 'atemplate'), 'next-evals');

/** vercel/next.js の canary のコミット。課題の内容をこのコミットに固定する。 */
export const SUITE_REF = '9218a46e489535377ea106fa1bb5161201795d2c';
export const NEXT_VERSION = '16.5.1';

export const NEXT_TASKS = [
  'agent-021-avoid-fetch-in-effect',
  'agent-029-use-cache-directive',
  'agent-037-updatetag-cache',
  'agent-041-optimize-ppr-shell',
  'agent-052-cache-components-session-isolation',
  'agent-059-bundle-audit-server-leaks',
] as const;

export type NextCondition = 'none' | 'rules';
export const CONDITIONS: readonly NextCondition[] = ['none', 'rules'];

/** atemplate のルールを課題の構成に合わせる。課題のアプリは src/ を使わず、ルートに app/ を置く。 */
export function adaptRule(text: string): string {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (match === null || !/\npaths:\n/.test(`\n${match[1]}`)) throw new Error('ルールに paths の frontmatter が無い');
  if (!text.includes('src/app')) throw new Error('ルールに src/app の記述が無い');
  return text.replaceAll('src/app', 'app');
}

export interface Outcome {
  readonly task: string;
  readonly condition: NextCondition;
  readonly trial: number;
  readonly pass: boolean;
  readonly failed: readonly string[];
  readonly total: number;
  readonly exit: number | null;
  readonly cost?: number;
  readonly seconds: number;
}

export function passes(outcomes: readonly Outcome[], condition: NextCondition): number {
  return outcomes.filter((each) => each.condition === condition && each.pass).length;
}

/** 実行前に決めた基準。rules の合格数が none より 2 以上多ければ効果あり、2 以上少なければ app.md を見直す。 */
export function verdict(outcomes: readonly Outcome[]): 'effective' | 'review' | 'no-difference' {
  if (outcomes.length === 0) throw new Error('結果が無い');
  const diff = passes(outcomes, 'rules') - passes(outcomes, 'none');
  if (diff >= 2) return 'effective';
  if (diff <= -2) return 'review';
  return 'no-difference';
}

export function table(outcomes: readonly Outcome[]): string {
  const tasks = [...new Set(outcomes.map((each) => each.task))];
  const lines = ['| 課題 | none | rules |', '| -- | -- | -- |'];
  const cell = (task: string | null, condition: NextCondition): string => {
    const runs = outcomes.filter((each) => each.condition === condition && (task === null || each.task === task));
    return `${runs.filter((each) => each.pass).length}/${runs.length}`;
  };
  for (const task of tasks) lines.push(`| ${task} | ${cell(task, 'none')} | ${cell(task, 'rules')} |`);
  lines.push(`| 計 | ${cell(null, 'none')} | ${cell(null, 'rules')} |`);
  return lines.join('\n');
}

function sh(command: string, args: readonly string[], cwd: string): string {
  return execFileSync(command, [...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
}

const git = (cwd: string, ...args: string[]): string => sh('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@localhost', ...args], cwd).trim();

/** 課題を sparse・blobless の clone で取得する。 */
function suite(): string {
  const dir = path.join(CACHE, SUITE_REF);
  const evals = path.join(dir, 'evals');
  const missing = NEXT_TASKS.some((task) => !existsSync(path.join(evals, 'evals', task, 'EVAL.ts')));
  if (!missing) return evals;
  if (!existsSync(path.join(dir, '.git'))) {
    mkdirSync(CACHE, { recursive: true });
    sh('git', ['clone', '-q', '--filter=blob:none', '--no-checkout', '--depth', '1', 'https://github.com/vercel/next.js.git', dir], CACHE);
  }
  sh('git', ['sparse-checkout', 'set', 'evals/lib', ...NEXT_TASKS.map((task) => `evals/evals/${task}`)], dir);
  sh('git', ['fetch', '-q', '--depth', '1', 'origin', SUITE_REF], dir);
  sh('git', ['checkout', '-q', SUITE_REF], dir);
  return evals;
}

/** 依存をインストールした課題のベース。EVAL.ts は含めない。1 回だけ作り、作業場所には複製する。 */
function base(task: string): string {
  const dir = path.join(CACHE, 'base', SUITE_REF, task);
  if (existsSync(path.join(dir, 'node_modules', 'next', 'package.json'))) return dir;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.dirname(dir), { recursive: true });
  cpSync(path.join(suite(), 'evals', task), dir, { recursive: true, filter: (file) => path.basename(file) !== 'EVAL.ts' });
  const manifestFile = path.join(dir, 'package.json');
  const manifest = JSON.parse(readFileSync(manifestFile, 'utf8')) as { dependencies: Record<string, string> };
  manifest.dependencies.next = NEXT_VERSION;
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  console.error(`[nextjs] ${task} の依存をインストールする`);
  sh('npm', ['install', '--no-audit', '--no-fund', '--loglevel=error'], dir);
  const playwright = path.join(dir, 'node_modules', '@playwright', 'test', 'cli.js');
  if (existsSync(playwright)) sh(process.execPath, [playwright, 'install', 'chromium'], dir);
  writeFileSync(path.join(dir, '.gitignore'), 'node_modules\n.next\n__agent_eval__\n');
  return dir;
}

function workspace(task: string, condition: NextCondition): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'dev-'));
  cpSync(base(task), dir, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const manifest = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { scripts?: Record<string, string> };
  if (manifest.scripts?.['eval:setup'] !== undefined) sh('npm', ['run', '-s', 'eval:setup'], dir);
  if (condition === 'rules') {
    mkdirSync(path.join(dir, '.claude', 'rules'), { recursive: true });
    writeFileSync(path.join(dir, '.claude', 'rules', 'app.md'), adaptRule(readFileSync(path.join(ROOT, 'template', 'atemplate', 'rules', 'app.md'), 'utf8')));
  }
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

function spawnAsync(command: string, args: readonly string[], cwd: string, input = ''): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(command, [...args], { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    child.stdin.end(input);
  });
}

async function pool<T, R>(items: readonly T[], size: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, size) }, async () => {
      while (next < items.length) {
        const index = next;
        next += 1;
        results[index] = await work(items[index] as T);
      }
    }),
  );
  return results;
}

/** stream-json の出力から、採点用の読みやすい transcript を作る。 */
export function transcriptText(streamJson: string): { text: string; cost?: number } {
  const lines: string[] = [];
  let cost: number | undefined;
  for (const raw of streamJson.split('\n')) {
    if (raw.trim() === '') continue;
    let event: { type?: string; message?: { content?: unknown }; total_cost_usd?: number; result?: string };
    try {
      event = JSON.parse(raw) as typeof event;
    } catch {
      continue;
    }
    if (event.type === 'result') {
      cost = event.total_cost_usd;
      if (typeof event.result === 'string') lines.push(`[result] ${event.result}`);
      continue;
    }
    const content = event.message?.content;
    if (!Array.isArray(content)) continue;
    for (const part of content as Array<Record<string, unknown>>) {
      if (part.type === 'text') lines.push(`[${event.type}] ${String(part.text)}`);
      if (part.type === 'tool_use') lines.push(`[tool_use ${String(part.name)}] ${JSON.stringify(part.input)}`);
      if (part.type === 'tool_result') {
        const body = typeof part.content === 'string' ? part.content : JSON.stringify(part.content);
        lines.push(`[tool_result] ${body.slice(0, 4000)}`);
      }
    }
  }
  return { text: lines.join('\n'), ...(cost === undefined ? {} : { cost }) };
}

const SHIM = `import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';

export const environment = { __judgeSubject: 'environment' };
export const transcript = { __judgeSubject: 'transcript' };

const SCHEMA = { type: 'object', additionalProperties: false, required: ['pass', 'reason'], properties: { pass: { type: 'boolean' }, reason: { type: 'string' } } };

function judge(subject, criterion) {
  const work = mkdtempSync(join(tmpdir(), 'judge-'));
  const schema = join(work, 'schema.json');
  const answer = join(work, 'answer.json');
  writeFileSync(schema, JSON.stringify(SCHEMA));
  const lines = ["You are a strict, skeptical judge evaluating an AI coding agent's work. Decide the criterion ONLY on clear evidence; when in doubt, FAIL it.", ''];
  if (subject === 'transcript') lines.push("Read the agent's transcript at __agent_eval__/transcript.txt to see how the agent worked. Cite what the transcript actually shows; do not assume.");
  else lines.push('Inspect the project in the current directory — read files, grep, run read-only commands as needed — to gather concrete evidence. Do not modify files.');
  lines.push('', 'Criterion: ' + criterion, '', 'Answer with pass (true/false) and a 1-2 sentence reason citing concrete evidence.');
  const result = spawnSync(process.env.CODEX, ['exec', '--skip-git-repo-check', '--ephemeral', '-s', 'read-only', '--output-schema', schema, '-o', answer, '-'], { input: lines.join('\\n'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 15 * 60 * 1000 });
  try {
    return JSON.parse(readFileSync(answer, 'utf8'));
  } catch {
    return { pass: false, reason: 'judge failed: exit ' + result.status + ' ' + String(result.stderr).slice(-300) };
  }
}

expect.extend({
  async toSatisfyCriterion(received, criterion) {
    const subject = received && received.__judgeSubject;
    if (subject !== 'environment' && subject !== 'transcript') return { pass: false, message: () => 'unknown judge subject' };
    const verdict = judge(subject, criterion);
    const log = join(process.cwd(), '__agent_eval__', 'judge.log');
    writeFileSync(log, (() => { try { return readFileSync(log, 'utf8'); } catch { return ''; } })() + JSON.stringify({ subject, criterion: criterion.slice(0, 200), ...verdict }) + '\\n');
    return { pass: Boolean(verdict.pass), message: () => (verdict.pass ? 'criterion satisfied: ' : 'criterion not satisfied: ') + verdict.reason };
  },
});
`;

const VITEST_CONFIG = `import { fileURLToPath } from 'node:url';
export default {
  root: process.cwd(),
  resolve: { alias: { '@vercel/agent-eval/eval': fileURLToPath(new URL('./eval-shim.mjs', import.meta.url)) } },
  test: { include: ['EVAL.ts'], testTimeout: 1_800_000, hookTimeout: 600_000, fileParallelism: false },
};
`;

const CODEX = process.env.CODEX ?? '/Users/toshikiimai/.local/share/mise/installs/node/24.11.1/bin/codex';

async function grade(task: string, dir: string, transcript: string): Promise<{ pass: boolean; failed: string[]; total: number }> {
  const evals = suite();
  cpSync(path.join(evals, 'evals', task, 'EVAL.ts'), path.join(dir, 'EVAL.ts'));
  const helper = path.join(dir, '__agent_eval__');
  mkdirSync(helper, { recursive: true });
  for (const file of readdirSync(path.join(evals, 'lib'))) {
    if (file.endsWith('.mjs') || file.endsWith('.js')) cpSync(path.join(evals, 'lib', file), path.join(helper, file));
  }
  writeFileSync(path.join(helper, 'eval-shim.mjs'), SHIM);
  writeFileSync(path.join(helper, 'vitest.config.mjs'), VITEST_CONFIG);
  writeFileSync(path.join(helper, 'transcript.txt'), transcript);
  const report = path.join(helper, 'vitest.json');
  const vitest = path.join(dir, 'node_modules', 'vitest', 'vitest.mjs');
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, [vitest, 'run', '--config', path.join(helper, 'vitest.config.mjs'), '--reporter=json', `--outputFile=${report}`], {
      cwd: dir,
      stdio: 'ignore',
      env: { ...process.env, CODEX, NEXT_TELEMETRY_DISABLED: '1' },
    });
    child.on('close', () => resolve());
  });
  try {
    const parsed = JSON.parse(readFileSync(report, 'utf8')) as { numTotalTests: number; testResults: Array<{ assertionResults: Array<{ title: string; status: string }> }> };
    const results = parsed.testResults.flatMap((each) => each.assertionResults);
    const failed = results.filter((each) => each.status !== 'passed').map((each) => each.title);
    return { pass: results.length > 0 && failed.length === 0, failed, total: results.length };
  } catch {
    return { pass: false, failed: ['採点を実行できなかった'], total: 0 };
  }
}

async function runOne(task: string, condition: NextCondition, trial: number, model: string, out: string): Promise<Outcome> {
  const dir = workspace(task, condition);
  const prompt = readFileSync(path.join(dir, 'PROMPT.md'), 'utf8').trim();
  console.error(`[nextjs] ${task} ${condition} #${trial} 開始 ${dir}`);
  const started = Date.now();
  const result = await spawnAsync('claude', ['-p', prompt, '--setting-sources', 'project', '--permission-mode', 'bypassPermissions', '--model', model, '--output-format', 'stream-json', '--verbose'], dir);
  const seconds = Math.round((Date.now() - started) / 1000);
  const name = `${task}-${condition}-${trial}`;
  writeFileSync(path.join(out, `${name}.jsonl`), result.stdout);
  const { text, cost } = transcriptText(result.stdout);
  const graded = await grade(task, dir, text);
  // 作業場所は確かめるために残すが、作り直せる node_modules と .next は消す。消さないと 1 回ごとにディスクが埋まっていく。
  for (const name of ['node_modules', '.next']) rmSync(path.join(dir, name), { recursive: true, force: true });
  writeFileSync(path.join(out, `${name}.workspace`), `${dir}\n`);
  console.error(`[nextjs] ${task} ${condition} #${trial}: ${graded.pass ? 'pass' : 'fail'} ${graded.failed.join(' / ')}`);
  return { task, condition, trial, pass: graded.pass, failed: graded.failed, total: graded.total, exit: result.code, seconds, ...(cost === undefined ? {} : { cost }) };
}

const LABEL = { effective: '効果あり（rules の合格数が 2 以上多い）', review: 'app.md を見直す（rules の合格数が 2 以上少ない）', 'no-difference': '差が無い' } as const;

function summary(outcomes: readonly Outcome[]): string {
  const cost = outcomes.reduce((sum, each) => sum + (each.cost ?? 0), 0);
  return `${table(outcomes)}\n\n- 判定: ${LABEL[verdict(outcomes)]}\n- エージェントの費用: $${cost.toFixed(2)}`;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      tasks: { type: 'string' },
      conditions: { type: 'string', default: 'none,rules' },
      trials: { type: 'string', default: '2' },
      concurrency: { type: 'string', default: '3' },
      model: { type: 'string', default: 'sonnet' },
      out: { type: 'string' },
    },
  });
  const tasks = values.tasks === undefined ? [...NEXT_TASKS] : values.tasks.split(',');
  for (const task of tasks) if (!(NEXT_TASKS as readonly string[]).includes(task)) throw new Error(`知らない課題: ${task}`);
  const conditions = (values.conditions ?? '').split(',') as NextCondition[];
  for (const condition of conditions) if (!CONDITIONS.includes(condition)) throw new Error(`知らない条件: ${condition}`);
  const out = path.resolve(values.out ?? path.join(ROOT, 'evals', 'results', `nextjs-${new Date().toISOString().replaceAll(':', '-')}`));
  mkdirSync(out, { recursive: true });
  suite();
  for (const task of tasks) base(task);
  const jobs = tasks.flatMap((task) => conditions.flatMap((condition) => Array.from({ length: Number(values.trials) }, (_, index) => ({ task, condition, trial: index + 1 }))));
  const outcomes: Outcome[] = [];
  await pool(jobs, Number(values.concurrency), async ({ task, condition, trial }) => {
    const outcome = await runOne(task, condition, trial, values.model ?? 'sonnet', out);
    outcomes.push(outcome);
    writeFileSync(path.join(out, 'outcomes.json'), `${JSON.stringify(outcomes, null, 2)}\n`);
    return outcome;
  });
  const text = summary(outcomes);
  writeFileSync(path.join(out, 'summary.md'), `${text}\n`);
  console.log(text);
  console.log(`\n結果: ${out}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
