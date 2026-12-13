/**
 * push の前の検証の記録（#21）。
 *
 * - atemplate ready: pnpm check、pnpm build、atemplate verify、atemplate verify formal を順に実行する。
 *   すべて成功し、実行の前後で作業ツリーが変わっていなければ .atemplate/passed/<tree>.json に記録する。
 * - atemplate prepush: git の pre-push フックから実行する。push するコミットの tree に記録が無ければ失敗にする。
 *
 * 記録は tree sha で照合する。記録した内容と同じ内容のコミットだけが push できる。
 *
 * 全段が通った記録からの変更が文言だけなどと判定できたときは、ブラウザの検証と形式検証を省く（scope.ts）。
 * 省いた段と理由は記録の skipped に残す。CI は省かずに全段を実行する。
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { appDir, compilerOptions } from '@atemplate/verify';

import { decideScope, LIGHT_SKIPPED_CHECKS, type Scope } from './scope.ts';

export const HOOKS_PATH = 'atemplate/hooks';

function git(app: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync('git', [...args], { cwd: app, encoding: 'utf8', env: env ?? process.env, maxBuffer: 64 * 1024 * 1024 }).trim();
}

/** 作業ツリー（追跡していない新しいファイルを含み、.gitignore の対象を除く）の tree sha。 */
export function workingTree(app: string): string {
  const work = mkdtempSync(path.join(tmpdir(), 'atemplate-index-'));
  try {
    const env = { ...process.env, GIT_INDEX_FILE: path.join(work, 'index') };
    try {
      git(app, ['read-tree', 'HEAD'], env);
    } catch {
      // コミットが無いリポジトリでは空のインデックスから始める。
    }
    git(app, ['add', '-A'], env);
    return git(app, ['write-tree'], env);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

const passedDir = (app: string): string => path.join(app, '.atemplate', 'passed');

export interface SkippedStep {
  readonly step: string;
  readonly reason: string;
}

export interface PassedDetails {
  readonly mode?: Scope['mode'];
  readonly base?: string | null;
  readonly changed?: readonly string[];
  readonly skipped?: readonly SkippedStep[];
}

export function recordPassed(app: string, tree: string, steps: readonly string[], details: PassedDetails = {}): string {
  mkdirSync(passedDir(app), { recursive: true });
  const file = path.join(passedDir(app), `${tree}.json`);
  const record = { tree, at: new Date().toISOString(), steps, mode: details.mode ?? 'full', base: details.base ?? null, changed: details.changed ?? [], skipped: details.skipped ?? [] };
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  return file;
}

export function hasPassed(app: string, tree: string): boolean {
  return existsSync(path.join(passedDir(app), `${tree}.json`));
}

export interface ReadyStep {
  readonly name: string;
  readonly command: string;
  readonly args: readonly string[];
}

export const READY_STEPS: readonly ReadyStep[] = [
  { name: 'pnpm check', command: 'pnpm', args: ['check'] },
  { name: 'pnpm build', command: 'pnpm', args: ['build'] },
  { name: 'atemplate verify', command: 'pnpm', args: ['-s', 'atemplate', 'verify'] },
  { name: 'atemplate verify formal', command: 'pnpm', args: ['-s', 'atemplate', 'verify', 'formal'] },
];

export interface ReadyPlan {
  readonly steps: readonly ReadyStep[];
  readonly skipped: readonly SkippedStep[];
}

/** 判定に合わせて実行する段と省く段を決める。port は atemplate verify が起動する reactive dev のポート。 */
export function planReady(scope: Scope, port?: string): ReadyPlan {
  const withPort = (step: ReadyStep): ReadyStep =>
    port === undefined || !step.name.startsWith('atemplate verify') || step.name === 'atemplate verify formal' ? step : { ...step, args: [...step.args, '--port', port] };
  if (scope.mode === 'full') return { steps: READY_STEPS.map(withPort), skipped: [] };
  const skip = LIGHT_SKIPPED_CHECKS.join(',');
  return {
    steps: READY_STEPS.filter((step) => step.name !== 'atemplate verify formal').map((step) =>
      step.name === 'atemplate verify' ? withPort({ name: `atemplate verify（${skip} を除く）`, command: step.command, args: [...step.args, '--skip', skip] }) : step,
    ),
    skipped: [...LIGHT_SKIPPED_CHECKS.map((name) => `atemplate verify ${name}`), 'atemplate verify formal'].map((step) => ({ step, reason: scope.reason })),
  };
}

export interface ReadyOptions {
  /** 判定せずにすべて実行する。 */
  readonly full?: boolean;
  readonly port?: string;
  /** テスト用。段の実行と生成物の書き出しを差し替える。 */
  readonly runStep?: (app: string, step: ReadyStep) => number | null;
  readonly writeGenerated?: (app: string) => void;
}

const spawnStep = (app: string, step: ReadyStep): number | null => spawnSync(step.command, [...step.args], { cwd: app, stdio: 'inherit' }).status;

/**
 * ビルドと reactive dev が作業ツリーに書くものを、作業ツリーを記録する前に書いておく。
 * 書かないと、ソースを変えた後や作ったばかりのアプリの最初の ready が「作業ツリーが変わった」で止まり、2 回目で通る。
 *
 * - reactive-state のコンパイラの出力（.reactive/ と生成ルート）。コミットする生成物で、ビルド ID はソースと出力から決まる。
 *   ビルドも同じものを書くので、先に書いておけばビルドで変わらない。拒否があれば書かずに失敗するので、後の段に任せる。
 * - Next.js が AGENTS.md に書く段。next dev はエージェントから動かしたときだけ書く。同じ関数を同じ環境変数で呼ぶ。
 */
export function writeGenerated(app: string): void {
  const cli = path.join(app, 'node_modules', '@arkorlab', 'reactive-state', 'src', 'compiler', 'cli.ts');
  if (existsSync(cli)) {
    spawnSync(process.execPath, [cli, 'src', '--out', '.reactive', '--app', appDir(app), ...compilerOptions(app)], { cwd: app, stdio: 'ignore' });
  }
  const info = path.join(app, 'node_modules', 'next', 'dist', 'server', 'lib', 'app-info-log.js');
  if (existsSync(info)) {
    const config = ['next.config.ts', 'next.config.mts', 'next.config.mjs', 'next.config.js']
      .map((name) => path.join(app, name))
      .filter((file) => existsSync(file))
      .map((file) => readFileSync(file, 'utf8'))
      .join('\n');
    const enabled = !/agentRules\s*:\s*false/.test(config);
    const script = `require(${JSON.stringify(info)}).syncAgentRulesForDev(process.cwd(), ${enabled}).catch(() => {})`;
    spawnSync(process.execPath, ['-e', script], { cwd: app, stdio: 'ignore' });
  }
}

/** 2 つの tree の間で変わったファイル。 */
function changedBetween(app: string, before: string, after: string): string[] {
  return git(app, ['diff', '--name-only', '--no-renames', before, after]).split('\n').filter((line) => line !== '');
}

export function ready(app: string, options: ReadyOptions = {}): number {
  const head = workingTree(app);
  (options.writeGenerated ?? writeGenerated)(app);
  const before = workingTree(app);
  const regenerated = changedBetween(app, head, before);
  const scope = options.full === true ? { mode: 'full' as const, base: null, changed: [], reason: '--full が指定された' } : decideScope(app, before);
  const plan = planReady(scope, options.port);
  if (scope.mode === 'light') {
    console.error(`[atemplate ready] 軽い ready: ${scope.reason}`);
    console.error(`[atemplate ready] 省く段: ${plan.skipped.map((each) => each.step).join(', ')}（CI ではすべて実行する。すべて実行するには --full）`);
  } else {
    console.error(`[atemplate ready] すべて実行する: ${scope.reason}`);
  }
  for (const step of plan.steps) {
    console.error(`[atemplate ready] ${step.name}`);
    const status = (options.runStep ?? spawnStep)(app, step);
    if (status !== 0) {
      console.error(`FAIL atemplate ready: ${step.name} が終了コード ${status ?? 'なし'} で終了した。修正してから再実行する。`);
      return 1;
    }
  }
  const after = workingTree(app);
  if (after !== before) {
    console.error(`FAIL atemplate ready: 実行中に作業ツリーが変わった（${changedBetween(app, before, after).join(', ')}）。変更を確認してから再実行する。`);
    return 1;
  }
  const file = recordPassed(
    app,
    after,
    plan.steps.map((step) => step.name),
    { mode: scope.mode, base: scope.base, changed: scope.changed, skipped: plan.skipped },
  );
  const skipped = plan.skipped.length === 0 ? 'すべての検証が通った' : `省いた段（${plan.skipped.map((each) => each.step).join(', ')}）を除く検証が通った`;
  console.log(`ok   atemplate ready: ${skipped}（記録: ${path.relative(app, file)}）。この内容のコミットを push できる。`);
  if (regenerated.length > 0) console.log(`     ビルドと reactive dev が書く生成物を書いた（${regenerated.slice(0, 3).join(', ')}${regenerated.length > 3 ? ` ほか ${regenerated.length - 3} 件` : ''}）。ソースと一緒にコミットする。`);
  return 0;
}

export interface PushCheck {
  readonly ok: boolean;
  readonly message: string;
}

/** pre-push の標準入力（<local ref> <local sha> <remote ref> <remote sha> の行）を照合する。 */
export function checkPrePush(app: string, input: string): PushCheck {
  const missing: string[] = [];
  for (const line of input.split('\n')) {
    const [localRef, localSha] = line.trim().split(/\s+/);
    if (localRef === undefined || localSha === undefined || /^0+$/.test(localSha)) continue;
    const tree = git(app, ['rev-parse', `${localSha}^{tree}`]);
    if (!hasPassed(app, tree)) missing.push(`${localRef}（${localSha.slice(0, 12)}）`);
  }
  if (missing.length === 0) return { ok: true, message: '' };
  return {
    ok: false,
    message: [
      `push するコミットの内容で検証が通った記録が無い: ${missing.join(', ')}`,
      '変更をコミットしてから pnpm atemplate ready を実行し、すべて通ってから push する。',
    ].join('\n'),
  };
}
