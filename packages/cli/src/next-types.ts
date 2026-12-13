/**
 * Next.js が .next に書く型（.next/types と、next dev が書く .next/dev/types）のうち、古くなったものを消す。
 *
 * validator.ts はルートのファイルを 1 つずつ import する。ルートを消したり動かしたりした後、
 * ビルドか next dev が書き直すまで消えたファイルを import したまま残り、tsgo がそこで失敗する。
 * どちらも次のビルドと next dev が作り直すので、import 先が無いものは消してから型検査する。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

export const NEXT_TYPE_DIRS = ['.next/types', '.next/dev/types'];

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs'];

/** validator.ts が import するアプリのファイルのうち、無いもの（validator.ts からの相対パス）。 */
export function missingImports(validator: string): string[] {
  const dir = path.dirname(validator);
  const specifiers = [...readFileSync(validator, 'utf8').matchAll(/import\(\s*["']([^"']+)["']\s*\)/g)].map((match) => match[1] as string);
  return specifiers
    .filter((specifier) => specifier.startsWith('.'))
    .filter((specifier) => {
      const base = path.resolve(dir, specifier).replace(/\.(js|jsx|mjs)$/, '');
      return !SOURCE_EXTENSIONS.some((extension) => existsSync(`${base}${extension}`));
    });
}

/** 古い型のフォルダを消し、消したフォルダ（アプリからの相対パス）を返す。 */
export function removeStaleNextTypes(app: string): string[] {
  const removed: string[] = [];
  for (const dir of NEXT_TYPE_DIRS) {
    const validator = path.join(app, dir, 'validator.ts');
    if (!existsSync(validator) || missingImports(validator).length === 0) continue;
    rmSync(path.join(app, dir), { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}

export interface Typecheck {
  readonly ok: boolean;
  readonly output: string;
  readonly removed: readonly string[];
}

/** 古い Next.js の型を消してから tsgo --noEmit を実行する。 */
export function typecheck(app: string): Typecheck {
  const removed = removeStaleNextTypes(app);
  const result = spawnSync(path.join(app, 'node_modules', '.bin', 'tsgo'), ['--noEmit'], { cwd: app, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}${result.error === undefined ? '' : String(result.error)}`.trim();
  return { ok: result.status === 0, output, removed };
}

export function removedNote(removed: readonly string[]): string {
  return `消えたルートを参照していた Next.js の型を消した: ${removed.join(', ')}（次のビルドと next dev が作り直す）`;
}
