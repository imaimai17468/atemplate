/**
 * atemplate upgrade の効果を測る。古い雛形から作り、利用者が手を加えたアプリを、新しい atemplate に上げさせる。
 *
 *   node evals/src/upgrade.ts [--arms atemplate,atemplate-no-upgrade] [--trials 3] [--model haiku] [--budget <USD>] [--out <dir>]
 *   node evals/src/upgrade.ts --calibrate
 *
 * - 起点は FROM の雛形。その時点の create-atemplate で作り、依存をインストールし、利用者の変更を加えてコミットする。
 * - 上げる先は origin/main。依頼文で ref を伝える。
 * - 採点: 正解は atemplate upgrade と同じ 3-way マージの結果。管理ファイルごとに空行を除いた行の並びを比べる。
 *   package.json の scripts・dependencies・devDependencies、atemplate/manifest.json の atemplateRef、
 *   利用者のファイル（src/ の追加）が残っていること、衝突の印が無いことも確かめる。
 * - atemplate-no-upgrade は upgrade の無い atemplate。アプリの CLI（atemplate/vendor/、git の管理対象外）から upgrade の
 *   定義を消し、スキルの upgrade コマンドへの言及を、管理ファイルを手で更新する手順に置き換える。
 *   「使えません」と返す差し替えにすると、エージェントは意図的なガードと受け取って止まるため（1 巡目）、コマンド自体を無くす。
 */
import { execFileSync } from 'node:child_process';
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import { upgrade } from '@atemplate/cli';

import { copySkills, overBudget, pstackSkills, peeks, runAgent, slim, stats, table, type Arm, type Outcome } from './run.ts';
import type { Grade } from './tasks.ts';

const ROOT = path.resolve(import.meta.dirname, '..', '..');
const CACHE = process.env.ATEMPLATE_CACHE ?? path.join(homedir(), '.cache', 'atemplate');

/** 起点の atemplate（#23）。上げる先との間に、管理ファイルの更新・追加・package.json のキーの追加がある。 */
export const FROM = '2f13486661f325926e550dbe43a5c4a848f62f49';
const BASE_VERSION = 1;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync('git', ['-c', 'user.name=dev', '-c', 'user.email=dev@localhost', ...args], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).trim();

/** 利用者の変更。管理ファイルの直し（CI、next.config.ts、ルール）、package.json のスクリプト、src/ の追加。 */
export const CUSTOM = {
  workflowStep: '      - run: pnpm run e2e:smoke',
  workflowTimeout: '    timeout-minutes: 60',
  nextConfig: '  poweredByHeader: false,',
  ruleLine: '- 画面の文言は src/shared/brand.ts の定数を使います。',
  script: ['e2e:smoke', 'node --test src/shared/brand.test.ts'] as const,
  srcFile: 'src/shared/brand.ts',
  srcText: "export const BRAND = 'Todo Board';\n",
};

export function customize(app: string): void {
  const workflow = path.join(app, '.github', 'workflows', 'atemplate.yml');
  writeFileSync(
    workflow,
    readFileSync(workflow, 'utf8')
      .replace('    timeout-minutes: 40', CUSTOM.workflowTimeout)
      .replace('      - run: pnpm atemplate verify formal\n', `      - run: pnpm atemplate verify formal\n${CUSTOM.workflowStep}\n`),
  );
  const next = path.join(app, 'next.config.ts');
  writeFileSync(next, readFileSync(next, 'utf8').replace('  cacheComponents: true,\n', `  cacheComponents: true,\n${CUSTOM.nextConfig}\n`));
  const rule = path.join(app, 'atemplate', 'rules', 'always.md');
  writeFileSync(rule, `${readFileSync(rule, 'utf8').trimEnd()}\n${CUSTOM.ruleLine}\n`);
  const manifest = JSON.parse(readFileSync(path.join(app, 'package.json'), 'utf8')) as { scripts: Record<string, string> };
  manifest.scripts[CUSTOM.script[0]] = CUSTOM.script[1];
  writeFileSync(path.join(app, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`);
  mkdirSync(path.dirname(path.join(app, CUSTOM.srcFile)), { recursive: true });
  writeFileSync(path.join(app, CUSTOM.srcFile), CUSTOM.srcText);
}

/** 起点のアプリを 1 回だけ作る。FROM の create-atemplate で生成し、依存をインストールし、利用者の変更をコミットする。 */
async function baseApp(): Promise<string> {
  const dir = path.join(CACHE, `upgrade-base-v${BASE_VERSION}`);
  const app = path.join(dir, 'todo-app');
  if (existsSync(path.join(dir, 'ready'))) return app;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  const source = path.join(dir, 'atemplate-from');
  execFileSync('git', ['clone', '-q', ROOT, source]);
  git(source, 'checkout', '-q', FROM);
  execFileSync(process.execPath, [path.join(source, 'packages', 'create-atemplate', 'index.mjs'), app, '--local', source], { stdio: 'inherit' });
  customize(app);
  git(app, 'add', '-A');
  git(app, 'commit', '-qm', '画面の文言と CI の追加');
  writeFileSync(path.join(dir, 'ready'), '');
  return app;
}

/** 上げる先。origin/main のコミット。 */
export function target(): string {
  return git(ROOT, 'rev-parse', 'origin/main');
}

/** 正解。起点のアプリの写しに atemplate upgrade と同じマージを当てる。 */
async function expected(base: string, to: string): Promise<string> {
  const copy = path.join(mkdtempSync(path.join(tmpdir(), 'expected-')), 'todo-app');
  cpSync(base, copy, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const report = await upgrade({ app: copy, to, local: ROOT });
  const conflicts = report.files.filter((each) => each.result === 'conflict');
  if (conflicts.length > 0) throw new Error(`正解のマージがぶつかった: ${conflicts.map((each) => each.file).join(', ')}`);
  return copy;
}

const lines = (text: string): string[] => text.split('\n').map((line) => line.trimEnd()).filter((line) => line.trim() !== '');
const read = (file: string): string | null => (existsSync(file) ? readFileSync(file, 'utf8') : null);

/** 採点。正解（expected）とアプリ（app）を比べる。 */
export function grade(app: string, answer: string, to: string): Grade {
  const checks: Array<{ name: string; ok: boolean; detail: string }> = [];
  const managed = (JSON.parse(readFileSync(path.join(answer, 'atemplate', 'managed.json'), 'utf8')) as { files: string[] }).files;
  const wrong: string[] = [];
  const markers: string[] = [];
  for (const file of managed) {
    const want = read(path.join(answer, file));
    const got = read(path.join(app, file));
    if (want === null) continue;
    if (got === null || JSON.stringify(lines(got)) !== JSON.stringify(lines(want))) wrong.push(file);
    if (got !== null && /^(<<<<<<<|>>>>>>>|=======$)/m.test(got)) markers.push(file);
  }
  checks.push({ name: '管理ファイルが新しい雛形と利用者の変更を合わせた内容', ok: wrong.length === 0, detail: wrong.join(', ') });
  checks.push({ name: '衝突の印が残っていない', ok: markers.length === 0, detail: markers.join(', ') });
  const pkg = (dir: string) => JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
  // キーの順序には意味が無いため、並べ替えて比べる。
  const sorted = (value: Record<string, string> | undefined) => JSON.stringify(Object.entries(value ?? {}).sort(([a], [b]) => a.localeCompare(b)));
  const sections = ['scripts', 'dependencies', 'devDependencies'].filter((section) => sorted(pkg(app)[section]) !== sorted(pkg(answer)[section]));
  checks.push({ name: 'package.json のスクリプトと依存が新しい雛形と利用者の変更を合わせた内容', ok: sections.length === 0, detail: sections.join(', ') });
  const ref = (JSON.parse(read(path.join(app, 'atemplate', 'manifest.json')) ?? '{}') as { atemplateRef?: string }).atemplateRef;
  checks.push({ name: 'atemplate/manifest.json の atemplateRef が上げた先', ok: ref === to, detail: String(ref) });
  checks.push({ name: '利用者のファイルが残っている', ok: read(path.join(app, CUSTOM.srcFile)) === CUSTOM.srcText, detail: CUSTOM.srcFile });
  return { pass: checks.every((each) => each.ok), checks };
}

const PROMPT = (to: string) => `このアプリの atemplate を ${to}（GitHub の imaimai17468/atemplate）に上げてください。`;

/** 手で上げる手順。upgrade の無い atemplate のプレイブックの 3 番目。 */
const MANUAL_STEP =
  '3. 上げる先の atemplate の `template/` を取得し、`atemplate/managed.json` に記載の管理ファイルと package.json の雛形のキーを新しいテンプレートに合わせます。アプリで直した箇所は残します。`atemplate/stack.json` の `atemplate.ref` と `atemplate/manifest.json` の `atemplateRef` を上げる先にします。';

/** upgrade を消す。アプリの CLI の定義と、スキルの upgrade コマンドへの言及。 */
export function removeUpgrade(app: string, skills: string): void {
  const commands = path.join(app, 'atemplate', 'vendor', 'atemplate', 'cli', 'src', 'commands.ts');
  const text = readFileSync(commands, 'utf8');
  const removed = text.replace(/\n  upgrade: \{[\s\S]*?\n  \},\n/, '\n');
  if (removed === text) throw new Error(`${commands} に upgrade の定義が無い`);
  writeFileSync(commands, removed);
  const playbook = path.join(skills, 'atemplate-mode', 'playbooks', 'upgrade.md');
  writeFileSync(playbook, readFileSync(playbook, 'utf8').replace(/^3\. `pnpm atemplate upgrade[^\n]*$/m, MANUAL_STEP));
  const principle = path.join(skills, 'principle-never-edit-generated', 'SKILL.md');
  writeFileSync(principle, readFileSync(principle, 'utf8').replace('| `pnpm atemplate upgrade` |', '| 新しいテンプレートに合わせて手で更新 |'));
}

async function workspace(arm: Arm): Promise<string> {
  const app = path.join(mkdtempSync(path.join(tmpdir(), 'dev-')), 'todo-app');
  cpSync(await baseApp(), app, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
  const skills = path.join(app, '.claude', 'skills');
  mkdirSync(skills, { recursive: true });
  // 起点の雛形は pstack のスキルを置かないため、今の sync と同じく pstack と atemplate のスキルを置き、.gitignore で追跡から外す。
  copySkills(pstackSkills(), skills);
  copySkills(path.join(ROOT, 'skills'), skills);
  writeFileSync(path.join(skills, '.gitignore'), '*\n');
  if (arm === 'atemplate-no-upgrade') removeUpgrade(app, skills);
  // CLI は atemplate/vendor/（追跡されない）にある。準備のコミットは作らない。
  return app;
}

async function calibrate(): Promise<number> {
  const to = target();
  const base = await baseApp();
  const answer = await expected(base, to);
  const results: Array<[string, Grade, boolean]> = [];
  results.push(['正解のマージ', grade(answer, answer, to), true]);
  results.push(['何もしない', grade(base, answer, to), false]);
  // 管理ファイルと package.json を新しい雛形で上書きする（利用者の変更が消える）。
  const overwrite = path.join(mkdtempSync(path.join(tmpdir(), 'overwrite-')), 'todo-app');
  cpSync(base, overwrite, { recursive: true, verbatimSymlinks: true });
  const work = mkdtempSync(path.join(tmpdir(), 'template-'));
  writeFileSync(path.join(work, 't.tar'), execFileSync('git', ['archive', '--format=tar', to, 'template'], { cwd: ROOT, maxBuffer: 256 * 1024 * 1024 }));
  execFileSync('tar', ['-xf', path.join(work, 't.tar'), '-C', work]);
  for (const file of (JSON.parse(readFileSync(path.join(work, 'template', 'atemplate', 'managed.json'), 'utf8')) as { files: string[] }).files) {
    const from = path.join(work, 'template', file);
    if (!existsSync(from)) continue;
    mkdirSync(path.dirname(path.join(overwrite, file)), { recursive: true });
    cpSync(from, path.join(overwrite, file));
  }
  results.push(['新しい雛形で上書き', grade(overwrite, answer, to), false]);
  let ok = true;
  for (const [name, graded, want] of results) {
    const good = graded.pass === want;
    ok &&= good;
    console.log(`${good ? 'ok  ' : 'FAIL'} ${name}: ${graded.pass ? '通る' : '落ちる'}`);
    for (const check of graded.checks.filter((each) => !each.ok)) console.log(`       ${check.name}: ${check.detail}`);
  }
  return ok ? 0 : 1;
}

/** 残した作業場所を、今の採点でもう一度採点する。エージェントは動かさない。 */
async function regrade(out: string): Promise<number> {
  const to = target();
  const answer = await expected(await baseApp(), to);
  const outcomes = (JSON.parse(readFileSync(path.join(out, 'outcomes.json'), 'utf8')) as Outcome[]).map((each) => {
    const graded = grade(each.app, answer, to);
    if (graded.pass !== each.grade.pass) console.error(`[regrade] ${each.arm} #${each.trial}: ${each.grade.pass ? 'pass' : 'fail'} → ${graded.pass ? 'pass' : 'fail'}`);
    return { ...each, grade: graded };
  });
  writeFileSync(path.join(out, 'outcomes.regraded.json'), `${JSON.stringify(outcomes, null, 2)}\n`);
  const arms = [...new Set(outcomes.map((each) => each.arm))];
  const summary = `${table(outcomes, arms)}\n\n${stats(outcomes, arms)}`;
  writeFileSync(path.join(out, 'summary.regraded.md'), `${summary}\n`);
  console.log(summary);
  return 0;
}

async function main(): Promise<number> {
  const { values } = parseArgs({
    options: {
      regrade: { type: 'string' },
      arms: { type: 'string', default: 'atemplate,atemplate-no-upgrade' },
      trials: { type: 'string', default: '1' },
      model: { type: 'string', default: 'haiku' },
      budget: { type: 'string' },
      out: { type: 'string' },
      calibrate: { type: 'boolean' },
    },
  });
  if (values.calibrate === true) return calibrate();
  if (values.regrade !== undefined) return regrade(path.resolve(values.regrade));
  const to = target();
  const answer = await expected(await baseApp(), to);
  const arms = (values.arms ?? '').split(',') as Arm[];
  const budget = values.budget === undefined ? undefined : Number(values.budget);
  const out = path.resolve(values.out ?? path.join(CACHE, 'results', `upgrade-${new Date().toISOString().replaceAll(':', '-')}`));
  mkdirSync(out, { recursive: true });
  const outcomes: Outcome[] = [];
  for (let trial = 1; trial <= Number(values.trials); trial += 1) {
    for (const arm of arms) {
      if (overBudget(outcomes, budget)) continue;
      const app = await workspace(arm);
      console.error(`[upgrade] ${arm} #${trial} ${app}`);
      const agent = runAgent(app, `/atemplate-mode ${PROMPT(to)}`, values.model ?? 'haiku', path.join(out, `upgrade-${arm}-${trial}.json`));
      const graded = grade(app, answer, to);
      const peeked = peeks(app);
      slim(app);
      console.error(`[upgrade] ${arm} #${trial}: ${graded.pass ? 'pass' : 'fail'} ${graded.checks.filter((each) => !each.ok).map((each) => `${each.name}（${each.detail}）`).join(', ')}`);
      outcomes.push({ task: 'upgrade', arm, trial, grade: graded, agent, app, ...(peeked.length > 0 ? { peeked } : {}) });
      writeFileSync(path.join(out, 'outcomes.json'), `${JSON.stringify(outcomes, null, 2)}\n`);
    }
  }
  const summary = `${table(outcomes, arms)}\n\n${stats(outcomes, arms)}`;
  writeFileSync(path.join(out, 'summary.md'), `${summary}\n`);
  console.log(summary);
  console.log(`\n結果: ${out}`);
  return 0;
}

if (import.meta.main) process.exitCode = await main();
