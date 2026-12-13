/**
 * atemplate ready の範囲の判定（軽い ready）。
 *
 * 全段が通った記録（基準）から今の作業ツリーまでの変更が、画面の構造・権限・データ・ルート・設定に触れないと
 * 判定できたときだけ、ブラウザの検証（two-users、matrix、limits）と形式検証を省く。
 * 省いた段の結果は基準のときと変わらない、という理由で省く。判定できないときはすべて実行する。
 *
 * 省いてよい変更:
 * - src/ の外の Markdown（アプリの実行に使われない）
 * - src/ の中のテスト（*.test.ts、*.test.tsx。pnpm check が実行する）
 * - src/ の .tsx の、タグで始まる行の中のタグの間の文言だけの書き換え。
 *   ただし変わった行に .atemplate/verify.json の画面の名前（button、name）を含むものは除く。
 *   ブラウザの検証はその名前で要素を探すため。
 *
 * - reactive-state の生成物（.reactive/）の、ビルド ID と要素の文言だけの書き換え。ソースを変えるとビルドが書き換える。
 *   生成物がソースと合っているかは、軽い ready でも atemplate verify refusals が確かめる。
 *
 * CSS は要素を隠して画面の検証の結果を変えうるので、省く対象にしない。
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

/** 軽い ready で省く verify の検証。 */
export const LIGHT_SKIPPED_CHECKS: readonly string[] = ['two-users', 'matrix', 'limits'];

export interface Scope {
  readonly mode: 'full' | 'light';
  /** 全段が通った基準の tree。full のときは null。 */
  readonly base: string | null;
  /** 基準からの変更。full のときは空。 */
  readonly changed: readonly string[];
  /** light のときは省く理由、full のときはすべて実行する理由。 */
  readonly reason: string;
}

interface PassedRecord {
  readonly tree: string;
  readonly at: string;
  readonly skipped?: readonly unknown[];
}

function git(app: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd: app, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] });
}

/** 全段を実行して通った記録の tree。新しい順。 */
export function fullRecords(app: string, limit = 20): string[] {
  const dir = path.join(app, '.atemplate', 'passed');
  if (!existsSync(dir)) return [];
  const records: PassedRecord[] = [];
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const record = JSON.parse(readFileSync(path.join(dir, name), 'utf8')) as PassedRecord;
      if (typeof record.tree !== 'string' || typeof record.at !== 'string') continue;
      if (Array.isArray(record.skipped) && record.skipped.length > 0) continue;
      records.push(record);
    } catch {
      // 読めない記録は基準にしない。
    }
  }
  return records
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, limit)
    .map((record) => record.tree);
}

/** 画面の検証が要素を探すときの名前（verify.json の button と name）。 */
export function screenNames(app: string): string[] {
  const file = path.join(app, '.atemplate', 'verify.json');
  if (!existsSync(file)) return [];
  const names = new Set<string>();
  const walk = (value: unknown): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) {
        if ((key === 'button' || key === 'name') && typeof inner === 'string' && inner.trim() !== '') names.add(inner.trim());
        else walk(inner);
      }
    }
  };
  walk(JSON.parse(readFileSync(file, 'utf8')) as unknown);
  return [...names];
}

/**
 * タグの間の文言。`>` の直前がタグ名・属性・式の終わりで、`<` の直後が閉じタグか開きタグのものだけを数える。
 * 比較演算子（`a > 1`）や式を含む文言は文言として扱わない。
 */
const TEXT_RUN = /(?<=[\w"'}/])>[^<>{}()=;&|`'"]*<(?=[/A-Za-z])/g;

/** `{}` の式の外にある位置（文字列の中の括弧は数えない）。式の中の `>` と `<` を文言と取り違えないため。 */
function outsideExpressions(line: string): boolean[] {
  const outside: boolean[] = [];
  let depth = 0;
  let quote: string | null = null;
  // 括弧と引用符は UTF-16 の 1 単位なので、replace の offset と同じ単位で数える。
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] as string;
    outside.push(depth === 0 && quote === null);
    if (quote !== null) {
      if (char === quote) quote = null;
    } else if (char === '"' || char === "'" || char === '`') quote = char;
    else if (char === '{') depth += 1;
    else if (char === '}') depth -= 1;
    // 括弧が閉じすぎたら、どこも文言として扱わない。
    if (depth < 0) return Array.from({ length: line.length }, () => false);
  }
  return outside;
}

export function skeleton(line: string): string {
  const outside = outsideExpressions(line);
  return line.replace(TEXT_RUN, (match, offset: number) => (outside.slice(offset, offset + match.length).every(Boolean) ? '><' : match));
}

const isTagLine = (line: string): boolean => /^\s*</.test(line);

/** -U0 の差分を、ハンクごとの削除した行と追加した行に分ける。読めなければ理由を返す。 */
function hunksOf(diff: string): { removed: string[]; added: string[] }[] | string {
  const hunks: { removed: string[]; added: string[] }[] = [];
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) hunks.push({ removed: [], added: [] });
    else if (hunks.length === 0) {
      // 最初の @@ より前は見出し。
      if (line.startsWith('Binary files')) return 'バイナリの変更';
      if (line.startsWith('old mode') || line.startsWith('new mode')) return 'ファイルのモードの変更';
    } else if (line.startsWith('-')) hunks.at(-1)?.removed.push(line.slice(1));
    else if (line.startsWith('+')) hunks.at(-1)?.added.push(line.slice(1));
  }
  return hunks.length === 0 ? '差分を読めない' : hunks;
}

/** 各ハンクが同じ行数の書き換えで、対応する行がそれぞれ check を満たすなら null、そうでなければ理由を返す。 */
function pairedDiff(diff: string, check: (before: string, after: string) => string | null): string | null {
  const hunks = hunksOf(diff);
  if (typeof hunks === 'string') return hunks;
  for (const { removed, added } of hunks) {
    if (removed.length !== added.length) return '行の追加か削除がある';
    for (const [index, before] of removed.entries()) {
      const why = check(before, added[index] as string);
      if (why !== null) return why;
    }
  }
  return null;
}

/** -U0 の差分の 1 ファイル分が、タグの間の文言だけの書き換えなら null、そうでなければ理由を返す。 */
export function textOnlyDiff(diff: string, names: readonly string[]): string | null {
  return pairedDiff(diff, (before, after) => {
    if (!isTagLine(before) || !isTagLine(after) || skeleton(before) !== skeleton(after)) return `タグの間の文言以外が変わった行がある: ${after.trim()}`;
    const name = names.find((each) => before.includes(each) || after.includes(each));
    return name === undefined ? null : `画面の検証が使う名前「${name}」を含む行が変わった`;
  });
}

/** reactive-state の生成物（.reactive/）のビルド ID。ソースが変わるたびに変わる。 */
const BUILD_ID = /\bb_[0-9a-f]{8,}\b/g;

/**
 * 生成物の 1 行の要素の呼び出し（`$.h("h2", { ... }, "文言"),`）の、最後の引数の文字列。
 * ソースのタグの間の文言は、生成物ではこの位置に出る。
 */
const GENERATED_TEXT = /^(\s*\$\.h\(.*,\s*)"(?:[^"\\]|\\.)*"(\),?)$/;

const normalizeGenerated = (line: string): string => line.replace(BUILD_ID, 'b_').replace(GENERATED_TEXT, '$1""$2');

/** -U0 の差分の 1 ファイル分が、ビルド ID と要素の文言だけの書き換えなら null、そうでなければ理由を返す。 */
export function generatedDiff(diff: string): string | null {
  return pairedDiff(diff, (before, after) =>
    normalizeGenerated(before) === normalizeGenerated(after) ? null : `ビルド ID と要素の文言以外が変わった行がある: ${after.trim()}`,
  );
}

type Kind = { readonly ok: true } | { readonly ok: false; readonly why: string };

function classify(app: string, base: string, current: string, status: string, file: string, names: readonly string[]): Kind {
  if (!file.startsWith('src/') && file.endsWith('.md') && !file.startsWith('atemplate/') && !file.startsWith('.atemplate/')) return { ok: true };
  if (file.startsWith('src/') && /\.test\.tsx?$/.test(file)) return { ok: true };
  if (status !== 'M') return { ok: false, why: `${file} の追加・削除・種類の変更` };
  const diff = (): string => git(app, ['diff', '-U0', '--no-color', '--no-renames', '--no-ext-diff', base, current, '--', file]);
  let why: string | null;
  if (file.startsWith('.reactive/')) why = generatedDiff(diff());
  else if (file.startsWith('src/') && file.endsWith('.tsx')) why = textOnlyDiff(diff(), names);
  else return { ok: false, why: `${file} は省いてよい変更の対象外` };
  return why === null ? { ok: true } : { ok: false, why: `${file}: ${why}` };
}

function changedPaths(app: string, base: string, current: string): [string, string][] {
  return git(app, ['diff', '--name-status', '--no-renames', base, current])
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => {
      const [status, ...rest] = line.split('\t');
      return [status as string, rest.join('\t')];
    });
}

const full = (reason: string): Scope => ({ mode: 'full', base: null, changed: [], reason });

/** 今の作業ツリー（current）で省いてよい段があるかを判定する。判定できなければ full。 */
export function decideScope(app: string, current: string): Scope {
  let names: string[];
  try {
    names = screenNames(app);
  } catch {
    return full('.atemplate/verify.json を読めない');
  }
  let best: { base: string; changed: [string, string][] } | null = null;
  for (const base of fullRecords(app)) {
    try {
      const changed = changedPaths(app, base, current);
      if (best === null || changed.length < best.changed.length) best = { base, changed };
    } catch {
      // 基準の tree が無い（gc で消えたなど）ものは使わない。
    }
  }
  if (best === null) return full('全段が通った記録が無い');
  try {
    for (const [status, file] of best.changed) {
      const kind = classify(app, best.base, current, status, file, names);
      if (!kind.ok) return full(`基準 ${best.base.slice(0, 12)} からの変更に、省いてよいと判定できないものがある（${kind.why}）`);
    }
  } catch (error) {
    return full(`差分を判定できない（${error instanceof Error ? error.message : String(error)}）`);
  }
  return {
    mode: 'light',
    base: best.base,
    changed: best.changed.map(([, file]) => file),
    reason: `基準 ${best.base.slice(0, 12)} からの変更が、Markdown、テスト、タグの間の文言、生成物のビルド ID と文言だけで、画面の構造・権限・データ・ルート・設定に触れない`,
  };
}
