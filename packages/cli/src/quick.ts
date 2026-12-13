/**
 * atemplate quick: 完了と言う前に、変えたファイルに関わる速い検査だけを回す（設計 5 章の 4 段目）。
 * フックはここにだけ使う。Claude Code の Stop と Cursor の stop から呼ぶ。
 *
 * 回すもの: 型検査（消えたルートを参照する Next.js の型は先に消す）、変えたファイルの lint、関わるテスト、コンパイラの --check、ルールの書き出しの古さ。
 * ブラウザを使う検証（atemplate verify）は遅いので回さない。完了の報告では atemplate verify の結果を別に貼る。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { runCompilerCheck } from '@atemplate/verify';

import { removedNote, typecheck } from './next-types.ts';
import { writeRules } from './rules.ts';

export interface Step {
  readonly name: string;
  readonly ok: boolean;
  readonly output: string;
}

function git(app: string, args: readonly string[]): string {
  const result = spawnSync('git', [...args], { cwd: app, encoding: 'utf8' });
  return result.status === 0 ? result.stdout : '';
}

export function changedFiles(app: string): string[] {
  const tracked = git(app, ['diff', '--name-only', 'HEAD']).split('\n');
  const untracked = git(app, ['ls-files', '--others', '--exclude-standard']).split('\n');
  return [...new Set([...tracked, ...untracked])].filter((file) => file !== '' && existsSync(path.join(app, file)));
}

function run(app: string, name: string, command: string, args: readonly string[]): Step {
  const result = spawnSync(command, [...args], { cwd: app, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`.trim();
  return { name, ok: result.status === 0, output: output.split('\n').slice(-40).join('\n') };
}

const bin = (app: string, name: string): string => path.join(app, 'node_modules', '.bin', name);

/** reactive-state の生成物。lint の対象外なので、渡すと lint が「対象のファイルが無い」で失敗する。 */
export const GENERATED = ['.reactive/', 'src/app/api/reactive-state/'];

/** 型検査の要否を決めるコードと、lint とテストに渡す手で書いたコード。 */
export function codeFiles(files: readonly string[]): { readonly code: string[]; readonly written: string[] } {
  const code = files.filter((file) => /\.(ts|tsx|mts)$/.test(file) && !file.startsWith('atemplate/'));
  return { code, written: code.filter((file) => !GENERATED.some((prefix) => file.startsWith(prefix))) };
}

export function quickSteps(app: string, files: readonly string[], docsBase: string): Step[] {
  const { code, written } = codeFiles(files);
  const steps: Step[] = [];
  if (code.length > 0) {
    const checked = typecheck(app);
    const output = [checked.removed.length > 0 ? removedNote(checked.removed) : '', checked.ok ? '' : checked.output.split('\n').slice(-40).join('\n')];
    steps.push({ name: 'typecheck', ok: checked.ok, output: output.filter((line) => line !== '').join('\n') });
  }
  if (written.length > 0) {
    steps.push(run(app, 'lint', bin(app, 'vp'), ['lint', ...written]));
    steps.push(run(app, 'test', bin(app, 'vp'), ['test', 'related', ...written, '--run', '--passWithNoTests']));
  }
  if (files.some((file) => file.startsWith('src/') || file.startsWith('.reactive/'))) {
    const compiled = runCompilerCheck(app);
    const ok = compiled.refusals.length === 0 && compiled.stale.length === 0 && compiled.exit === 0;
    steps.push({ name: 'compiler', ok, output: ok ? '' : compiled.output.trim().split('\n').slice(-40).join('\n') });
  }
  if (files.some((file) => file.startsWith('atemplate/rules/'))) {
    const stale = writeRules(app, docsBase, true);
    steps.push({ name: 'rules', ok: stale.length === 0, output: stale.length === 0 ? '' : `ルールの出力が古い: ${stale.join(', ')}。pnpm atemplate rules を実行する。` });
  }
  return steps;
}

export function report(steps: readonly Step[]): string {
  const failed = steps.filter((step) => !step.ok);
  if (failed.length === 0) return `atemplate quick: ok（${steps.map((step) => step.name).join(', ') || '変更なし'}）`;
  return [
    `atemplate quick: ${failed.length} 件が失敗。完了と報告する前に修正する。`,
    ...failed.map((step) => `\n## ${step.name}\n${step.output}`),
    '\nブラウザを使う検証はここでは実行していない。完了の報告の前に pnpm atemplate verify も実行する。',
  ].join('\n');
}

export type Hook = 'claude' | 'cursor' | null;

interface HookInput {
  readonly stop_hook_active?: boolean;
  readonly loop_count?: number;
}

function readHookInput(): HookInput {
  try {
    return JSON.parse(readFileSync(0, 'utf8')) as HookInput;
  } catch {
    return {};
  }
}

/** フックの決まりに合わせて結果を返す。Claude Code は終了コード 2 と stderr、Cursor は followup_message。 */
export function quick(app: string, hook: Hook, docsBase: string): number {
  const input = hook === null ? {} : readHookInput();
  const steps = quickSteps(app, changedFiles(app), docsBase);
  const text = report(steps);
  const ok = steps.every((step) => step.ok);
  if (hook === 'claude') {
    if (ok) return 0;
    console.error(text);
    // 一度止めても直らないときは止め続けない。同じ指摘で回り続けないため。
    return input.stop_hook_active === true ? 0 : 2;
  }
  if (hook === 'cursor') {
    if (!ok && (input.loop_count ?? 0) < 1) console.log(JSON.stringify({ followup_message: text }));
    return 0;
  }
  console.log(text);
  return ok ? 0 : 1;
}
