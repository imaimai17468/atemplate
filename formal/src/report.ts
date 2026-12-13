/**
 * TLC の結果を期待と比べて 1 行にし、作業ディレクトリを片付ける。
 * 期待どおりなら (破れるはずの検査が破れたときも) 作業ディレクトリを消し、パスを出さない。
 * 期待と違ったときだけ、出力を out.txt に書いて残し、パスを出す。run.ts を実行するたびに $TMPDIR にたまらないようにするため。
 * keep (run.ts の --keep) なら結果にかかわらず残してパスを出す。期待どおりに破れた検査 (finding や reach) の反例を読むため。
 */
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { type Expectation, judge } from './checks.ts';
import type { TlcResult } from './tlc.ts';

export interface Outcome {
  readonly id: string;
  readonly expected: boolean;
  readonly line: string;
}

export function describe(expect: Expectation): string {
  return expect.result === 'pass' ? '通る' : `${expect.invariant} が破れる (${expect.kind})`;
}

/**
 * 結果を 1 行にする。extra は行の後ろに足す (例: 確かめた性質)。
 * kept は残したときだけ足す (例: 作業ディレクトリに置いたモデルのパス)。
 */
export function settle(id: string, expect: Expectation, result: TlcResult, extra = '', kept: (workDir: string) => string = () => '', keep = false): Outcome {
  const problem = judge(expect, result);
  const states = result.distinctStates === null ? '' : ` ${result.distinctStates} 状態`;
  const out = path.join(result.workDir, 'out.txt');
  if (problem === null) {
    const what = result.outcome === 'pass' ? '通った' : `${result.invariant} が破れた`;
    if (!keep) {
      rmSync(result.workDir, { recursive: true, force: true });
      return { id, expected: true, line: `ok      ${id}: ${what}${states}${extra}` };
    }
    writeFileSync(out, result.output);
    return { id, expected: true, line: `ok      ${id}: ${what}${states}${extra} 出力: ${out}${kept(result.workDir)}` };
  }
  writeFileSync(out, result.output);
  return { id, expected: false, line: `違う    ${id}: 期待は「${describe(expect)}」。${problem}。出力: ${out}${extra}${kept(result.workDir)}` };
}
