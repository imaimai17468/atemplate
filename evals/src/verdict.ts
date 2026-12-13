/**
 * guidance eval（prose.ts --compare）の判定。設計は evals/README.md の「判定の規則」。
 *
 * - 比べるのは、変更したファイルを読んだ課題だけ（relevantTasks）。
 * - 観点ごとに、課題ごとの base と head の平均の差を課題について平均した値を「低下」とする。総合（4 観点の平均）も同じ。
 * - 統計量は、4 つの観点の低下と、総合の低下の 2 倍のうちの最大。総合を 2 倍するのは、総合の基準（0.5 点）を観点の基準（1 点）と
 *   同じ尺度にするため。観点が少しずつ下がる悪化は総合で、1 つの観点が大きく下がる悪化は観点で捉える。
 * - 課題の中で条件のラベルを入れ替えた分布と比べる（max-T の permutation test）。
 *   5 つを同時に調べても、偶然で regressed になる確率は ALPHA 以下にとどまる。
 * - regressed は、p が ALPHA 以下で、どれかの観点の低下が MIN_DROP 以上か総合の低下が MIN_OVERALL_DROP 以上のときだけ。
 */
export const CRITERIA = ['terms', 'clarity', 'accuracy', 'rules'] as const;
export type Criterion = (typeof CRITERIA)[number];
export type Scores = Record<Criterion, number>;

export interface Scored {
  readonly task: string;
  readonly condition: string;
  readonly scores: Scores | null;
}

/** 実行前に決めた基準。観点の低下が 1 点未満なら、偶然でなくても regressed にしない。 */
export const MIN_DROP = 1;
/** 実行前に決めた基準。総合の低下が 0.5 点未満で、どの観点の低下も 1 点未満なら regressed にしない。 */
export const MIN_OVERALL_DROP = 0.5;
/** 実行前に決めた基準。4 つの観点をまとめた有意水準。 */
export const ALPHA = 0.05;
/** 入れ替えの組み合わせがこれ以下なら全部を数え、多ければ無作為に選ぶ。 */
const EXACT_LIMIT = 50_000;
const SAMPLES = 20_000;

export interface Comparison {
  /** 観点ごとの低下（base − head）。 */
  readonly drops: Scores;
  /** 総合（4 観点の平均）の低下。 */
  readonly overall: number;
  readonly worst: Criterion;
  /** 最も大きい低下以上の値が、ラベルを入れ替えて出る割合。 */
  readonly p: number;
  readonly regressed: boolean;
  /** 比べた課題。片方の条件に採点が無い課題は除く。 */
  readonly tasks: readonly string[];
  readonly runs: { readonly base: number; readonly head: number };
}

interface Group {
  readonly values: readonly Scores[];
  readonly base: number;
}

function groups(judged: readonly Scored[], tasks: readonly string[]): Map<string, Group> {
  const out = new Map<string, Group>();
  for (const task of tasks) {
    const base = judged.filter((each) => each.task === task && each.condition === 'base' && each.scores !== null).map((each) => each.scores as Scores);
    const head = judged.filter((each) => each.task === task && each.condition === 'head' && each.scores !== null).map((each) => each.scores as Scores);
    if (base.length === 0 || head.length === 0) continue;
    out.set(task, { values: [...base, ...head], base: base.length });
  }
  return out;
}

/** 課題ごとに、base とする添え字の集合を受け取って、観点ごとの低下を返す。 */
function dropsFor(all: readonly Group[], choice: readonly (readonly boolean[])[]): Scores {
  const drops = Object.fromEntries(CRITERIA.map((key) => [key, 0])) as Record<Criterion, number>;
  all.forEach((group, index) => {
    const isBase = choice[index] as readonly boolean[];
    for (const key of CRITERIA) {
      let baseSum = 0;
      let headSum = 0;
      group.values.forEach((value, at) => {
        if (isBase[at]) baseSum += value[key];
        else headSum += value[key];
      });
      drops[key] += (baseSum / group.base - headSum / (group.values.length - group.base)) / all.length;
    }
  });
  return drops;
}

const overallOf = (drops: Scores): number => CRITERIA.reduce((sum, key) => sum + drops[key], 0) / CRITERIA.length;
const statistic = (drops: Scores): number => Math.max(...CRITERIA.map((key) => drops[key]), 2 * overallOf(drops));

function combinations(size: number, pick: number): boolean[][] {
  const out: boolean[][] = [];
  const walk = (start: number, chosen: boolean[], left: number): void => {
    if (left === 0) {
      out.push([...chosen]);
      return;
    }
    for (let at = start; at <= size - left; at += 1) {
      chosen[at] = true;
      walk(at + 1, chosen, left - 1);
      chosen[at] = false;
    }
  };
  walk(0, Array.from({ length: size }, () => false), pick);
  return out;
}

function count(size: number, pick: number): number {
  let result = 1;
  for (let at = 0; at < pick; at += 1) result = (result * (size - at)) / (at + 1);
  return Math.round(result);
}

/** 再現できるように、種から作る擬似乱数（mulberry32）。 */
function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function shuffledChoice(size: number, pick: number, next: () => number): boolean[] {
  const order = Array.from({ length: size }, (_, index) => index);
  for (let at = size - 1; at > 0; at -= 1) {
    const other = Math.floor(next() * (at + 1));
    [order[at], order[other]] = [order[other] as number, order[at] as number];
  }
  const chosen = Array.from({ length: size }, () => false);
  for (const index of order.slice(0, pick)) chosen[index] = true;
  return chosen;
}

export function compareConditions(judged: readonly Scored[], tasks: readonly string[], seed = 1): Comparison {
  const byTask = groups(judged, tasks);
  const all = [...byTask.values()];
  const runs = { base: all.reduce((sum, group) => sum + group.base, 0), head: all.reduce((sum, group) => sum + group.values.length - group.base, 0) };
  const zero = Object.fromEntries(CRITERIA.map((key) => [key, 0])) as Scores;
  if (all.length === 0) return { drops: zero, overall: 0, worst: 'terms', p: 1, regressed: false, tasks: [], runs };
  const observedChoice = all.map((group) => group.values.map((_, at) => at < group.base));
  const drops = dropsFor(all, observedChoice);
  const observed = statistic(drops);
  const overall = overallOf(drops);
  const worst = CRITERIA.reduce((best, key) => (drops[key] > drops[best] ? key : best), CRITERIA[0] as Criterion);
  const total = all.reduce((product, group) => product * count(group.values.length, group.base), 1);
  let atLeast = 0;
  let trials = 0;
  if (total <= EXACT_LIMIT) {
    const options = all.map((group) => combinations(group.values.length, group.base));
    const walk = (index: number, choice: boolean[][]): void => {
      if (index === options.length) {
        trials += 1;
        if (statistic(dropsFor(all, choice)) >= observed - 1e-9) atLeast += 1;
        return;
      }
      for (const option of options[index] as boolean[][]) walk(index + 1, [...choice, option]);
    };
    walk(0, []);
  } else {
    const next = random(seed);
    // 観測した並びも 1 つとして数える（p が 0 にならない）。
    atLeast = 1;
    trials = 1;
    for (let sample = 0; sample < SAMPLES; sample += 1) {
      const choice = all.map((group) => shuffledChoice(group.values.length, group.base, next));
      trials += 1;
      if (statistic(dropsFor(all, choice)) >= observed - 1e-9) atLeast += 1;
    }
  }
  const p = atLeast / trials;
  const large = drops[worst] >= MIN_DROP || overall >= MIN_OVERALL_DROP;
  return { drops, overall, worst, p, regressed: large && p <= ALPHA, tasks: [...byTask.keys()], runs };
}

/** エージェントが常に読み込むファイル。claude -p --setting-sources project は CLAUDE.md（@AGENTS.md）を読み込む。 */
export const ALWAYS_LOADED = ['AGENTS.md', 'CLAUDE.md'] as const;

/** ツールの呼び出しから、そのファイルを読んだかを判定する。ディレクトリの一覧と検索は読んだとみなさない。 */
export function readFiles(calls: readonly ToolCall[], changed: readonly string[]): string[] {
  return changed.filter(
    (file) =>
      (ALWAYS_LOADED as readonly string[]).includes(file) ||
      calls.some((call) => {
        if (call.name === 'Read' || call.name === 'Edit' || call.name === 'Write') return call.path === file;
        if (call.name === 'Bash') return mentions(call.command ?? '', file);
        return false;
      }),
  );
}

/** シェルのコマンドがそのファイルを名指しするか。パスそのものか、`skills/x/*.md` のようなグロブで指す場合。 */
function mentions(command: string, file: string): boolean {
  if (command.includes(file)) return true;
  for (const token of command.split(/[\s;|&<>()'"]+/)) {
    if (!token.includes('*')) continue;
    const pattern = token.replace(/^\.\//, '').replace(/[.+?^${}()|[\]\\]/g, '\\$&').replaceAll('**/', '\u0000').replaceAll('*', '[^/]*').replaceAll('\u0000', '(?:.*/)?');
    if (new RegExp(`^${pattern}$`).test(file)) return true;
  }
  return false;
}

export interface ToolCall {
  readonly name: string;
  /** Read などの file_path をリポジトリからの相対パスにしたもの。 */
  readonly path?: string;
  readonly command?: string;
}

/** 変更したファイルを、どの条件のどの回かで 1 つでも読んだ課題。 */
export function relevantTasks(runs: readonly { readonly task: string; readonly calls: readonly ToolCall[] }[], changed: readonly string[]): string[] {
  const tasks = new Set<string>();
  for (const run of runs) if (readFiles(run.calls, changed).length > 0) tasks.add(run.task);
  return [...tasks];
}
