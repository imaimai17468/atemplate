/**
 * atemplate-formal の検証をまとめて動かす。期待と違う結果が 1 つでもあれば 1 で終わる。
 *
 *   node formal/run.ts                         すべて
 *   node formal/run.ts --only RowChanged       名前に RowChanged を含む検査だけ
 *   node formal/run.ts --app <src> --expect <expect.json>
 *                                       アプリ用のモデルを作って確かめる (fixture と雛形の代わりに)
 *   node formal/run.ts --list                  検査の一覧
 *
 * 順番: 道具 (Java と tla2tools.jar) -> TLA+ のモデル -> アプリ用のモデル -> コンパイラの性質。
 * 破れた検査の反例は作業ディレクトリに残す。パスを出すので /statechart で読む。
 */
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { EXPRS_VARIANTS } from './src/app-model/exprs-variants.ts';
import { applyVariant, FIXTURE_VARIANTS } from './src/app-model/fixture-variants.ts';
import { generateAppModel, propertiesOf, type Property, readExpectation } from './src/app-model/generate.ts';
import { TEMPLATE_VARIANTS } from './src/app-model/template-variants.ts';
import { UnsupportedError } from './src/app-model/translate.ts';
import { type Expectation, discoverModelChecks, judge } from './src/checks.ts';
import { brokenCompilerCopy, runCompilerProperty } from './src/compiler/property.ts';
import { ensureReactiveState } from './src/reactive-state.ts';
import { runTlc, type TlcResult } from './src/tlc.ts';
import { ensureJava, ensureTlaTools } from './src/tools.ts';

const ROOT = import.meta.dirname;
const MODELS = path.join(ROOT, 'models');
const FIXTURE_EXPECT = path.join(ROOT, 'app', 'next-project-todo.expect.json');
/** create-atemplate の雛形。アプリ用のモデルの生成器をこれでも確かめる。 */
const TEMPLATE_SRC = path.join(ROOT, '..', 'template', 'src');
const TEMPLATE_EXPECT = path.join(ROOT, 'app', 'template.expect.json');
/** 生成器の訳し方を確かめる小さなアプリ。実アプリで生成器が止まった形を持つ。 */
const EXPRS_SRC = path.join(ROOT, 'app', 'exprs', 'src');
const EXPRS_EXPECT = path.join(ROOT, 'app', 'exprs.expect.json');

interface Outcome {
  readonly id: string;
  readonly expected: boolean;
  readonly line: string;
}

const outcomes: Outcome[] = [];
const log = (line: string): void => { console.log(line); };

function describe(expect: Expectation): string {
  return expect.result === 'pass' ? '通る' : `${expect.invariant} が破れる (${expect.kind})`;
}

function report(id: string, expect: Expectation, result: TlcResult, extra = ''): void {
  const problem = judge(expect, result);
  const states = result.distinctStates === null ? '' : ` ${result.distinctStates} 状態`;
  if (problem === null) {
    const what = result.outcome === 'pass' ? '通った' : `${result.invariant} が破れた`;
    const kept = result.outcome === 'violation' ? ` 反例: ${path.join(result.workDir, 'out.txt')}` : '';
    outcomes.push({ id, expected: true, line: `ok      ${id}: ${what}${states}${extra}${kept}` });
    if (result.outcome === 'violation') writeFileSync(path.join(result.workDir, 'out.txt'), result.output);
    else rmSync(result.workDir, { recursive: true, force: true });
  } else {
    writeFileSync(path.join(result.workDir, 'out.txt'), result.output);
    outcomes.push({ id, expected: false, line: `違う    ${id}: 期待は「${describe(expect)}」。${problem}。出力: ${path.join(result.workDir, 'out.txt')}` });
  }
  log(outcomes.at(-1)?.line ?? '');
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      only: { type: 'string' },
      app: { type: 'string' },
      expect: { type: 'string' },
      'reactive-state': { type: 'string' },
      runs: { type: 'string', default: '100' },
      seed: { type: 'string', default: '20261210' },
      workers: { type: 'string' },
      list: { type: 'boolean', default: false },
      'skip-compiler': { type: 'boolean', default: false },
    },
  });
  const selected = (id: string): boolean => values.only === undefined || id.includes(values.only);
  const modelChecks = discoverModelChecks(MODELS).filter((check) => selected(check.id));
  type Variant = (typeof FIXTURE_VARIANTS)[number];
  const appChecks = [
    { id: 'AppPermissions_fixture', variant: null as Variant | null },
    ...FIXTURE_VARIANTS.map((variant) => ({ id: `AppPermissions_broken_${variant.id}`, variant })),
  ].filter((check) => values.app === undefined && selected(check.id));
  const templateChecks = [
    { id: 'AppPermissions_template', variant: null as Variant | null },
    ...TEMPLATE_VARIANTS.map((variant) => ({ id: `AppPermissions_template_broken_${variant.id}`, variant })),
  ].filter((check) => values.app === undefined && selected(check.id));
  const exprsChecks = [
    { id: 'AppPermissions_exprs', variant: null as Variant | null },
    ...EXPRS_VARIANTS.map((variant) => ({ id: `AppPermissions_exprs_broken_${variant.id}`, variant })),
  ].filter((check) => values.app === undefined && selected(check.id));
  const compilerChecks = ['CompilerNoServerValues', 'CompilerNoServerValues_broken_reads'].filter((id) => values.app === undefined && !values['skip-compiler'] && selected(id));

  if (values.list) {
    for (const check of modelChecks) log(`${check.id}: ${describe(check.expect)} ${check.description}`);
    for (const check of [...templateChecks, ...exprsChecks, ...appChecks]) log(`${check.id}: ${check.variant === null ? '通る' : `${check.variant.invariant} が破れる (broken) ${check.variant.description}`}`);
    for (const id of compilerChecks) log(`${id}: ${id.includes('broken') ? '漏れが見つかる (broken)' : '通る'}`);
    return 0;
  }

  const java = ensureJava(log);
  const jar = await ensureTlaTools(log);
  const workers = values.workers;

  for (const check of modelChecks) {
    const result = await runTlc({ java, jar, model: check.model, config: check.config, ...(workers !== undefined && { workers }) });
    report(check.id, check.expect, result);
  }

  if (values.app !== undefined) {
    if (values.expect === undefined) throw new Error('--app には --expect が要る');
    const expectation = readExpectation(values.expect);
    try {
      const model = generateAppModel({ srcDir: path.resolve(values.app), expectation });
      const result = await runTlc({ java, jar, model: { name: 'AppPermissions.tla', text: model.tla }, config: { name: 'AppPermissions.cfg', text: model.cfg } });
      writeFileSync(path.join(result.workDir, 'AppPermissions.tla'), model.tla);
      for (const write of model.covered) log(`        ${write.file}:${write.line} ${write.component} -> ${write.table}.${write.field} (${write.guards.join(', ') || 'ヘルパー無し'})`);
      for (const line of model.abstracted) log(`        対象外 (入力の検査): ${line}`);
      report('AppPermissions', { result: 'pass' }, result, ` ${propertiesOf(expectation).join(' ')} モデル: ${path.join(result.workDir, 'AppPermissions.tla')}`);
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      outcomes.push({ id: 'AppPermissions', expected: false, line: `違う    AppPermissions: 生成できない: ${error.message}` });
      log(outcomes.at(-1)?.line ?? '');
    }
  }

  /** アプリ用のモデルを作って確かめる。壊した版ならその性質だけを確かめて破れることを期待する。 */
  const checkApp = async (id: string, srcDir: string, expectation: ReturnType<typeof readExpectation>, variant: Variant | null): Promise<void> => {
    const expect: Expectation = variant === null ? { result: 'pass' } : { result: 'violation', invariant: variant.invariant, kind: 'broken' };
    const only: Property[] | undefined = variant === null ? undefined : [variant.invariant];
    try {
      const model = generateAppModel({
        srcDir,
        expectation,
        ...(variant !== null && { overrides: applyVariant(srcDir, variant) }),
        ...(only !== undefined && { only }),
      });
      // アプリ用のモデルは小さい。worker を 1 つにすると幅優先の順が決まり反例が最短になる。
      const result = await runTlc({ java, jar, model: { name: 'AppPermissions.tla', text: model.tla }, config: { name: 'AppPermissions.cfg', text: model.cfg }, workers: workers ?? '1' });
      if (variant !== null) writeFileSync(path.join(result.workDir, 'AppPermissions.tla'), model.tla);
      report(id, expect, result);
    } catch (error) {
      if (!(error instanceof UnsupportedError)) throw error;
      outcomes.push({ id, expected: false, line: `違う    ${id}: 生成できない: ${error.message}` });
      log(outcomes.at(-1)?.line ?? '');
    }
  };

  if (templateChecks.length > 0) {
    const expectation = readExpectation(TEMPLATE_EXPECT);
    for (const check of templateChecks) await checkApp(check.id, TEMPLATE_SRC, expectation, check.variant);
  }

  if (exprsChecks.length > 0) {
    const expectation = readExpectation(EXPRS_EXPECT);
    for (const check of exprsChecks) await checkApp(check.id, EXPRS_SRC, expectation, check.variant);
  }

  const needsCheckout = appChecks.length > 0 || compilerChecks.length > 0;
  const checkout = needsCheckout ? ensureReactiveState(values['reactive-state'], log) : null;

  if (checkout !== null) {
    const expectation = readExpectation(FIXTURE_EXPECT);
    for (const check of appChecks) await checkApp(check.id, checkout.fixtureSrc, expectation, check.variant);
    const runs = Number(values.runs);
    const seed = Number(values.seed);
    for (const id of compilerChecks) {
      const broken = id.includes('broken');
      const compilerSrc = broken ? brokenCompilerCopy(checkout.packageDir) : path.join(checkout.packageDir, 'src');
      try {
        const result = await runCompilerProperty({ packageDir: checkout.packageDir, compilerSrc, runs, seed });
        const expected = broken ? result.outcome === 'leak' : result.outcome === 'pass';
        const counts = ` ${result.runs} 回 (受け入れ ${result.accepted} / 拒否 ${result.refused}) seed=${seed}`;
        let line: string;
        if (result.outcome === 'pass') line = `${id}: 漏れ無し${counts}`;
        else if (result.outcome === 'leak') line = `${id}: 漏れた ${result.leaked.join(', ')}${counts}\n${result.counterexample ?? ''}`;
        else line = `${id}: 試し方の誤り: ${result.message}`;
        outcomes.push({ id, expected, line: `${expected ? 'ok    ' : '違う  '}  ${line}` });
        log(outcomes.at(-1)?.line ?? '');
      } finally {
        if (broken) rmSync(compilerSrc, { recursive: true, force: true });
      }
    }
  }

  const unexpected = outcomes.filter((outcome) => !outcome.expected);
  log('');
  log(`${outcomes.length} 件のうち期待どおりは ${outcomes.length - unexpected.length} 件。違うのは ${unexpected.length} 件。`);
  if (unexpected.length > 0) {
    log('違う結果は SKILL.md の「失敗を読む」に沿ってバグかモデルの誤りかを決める。');
    return 1;
  }
  return 0;
}

process.exitCode = await main();
