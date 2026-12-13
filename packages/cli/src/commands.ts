import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { ParseArgsOptionsConfig } from 'node:util';

import { alive, createFixture, instanceDoctor, launch, loadConfig, readLaunch, removeBuildCopies, runId, stop, VERIFIERS } from '@atemplate/verify';

import { doctor, failed, formatReport } from './doctor.ts';
import { runFormal } from './formal.ts';
import { checkPrePush, ready } from './gate.ts';
import { removedNote, typecheck } from './next-types.ts';
import { quick, type Hook } from './quick.ts';
import { writeRules } from './rules.ts';
import { formatUpgrade, upgrade } from './upgrade.ts';

export type Values = Record<string, string | boolean | string[] | undefined>;

export interface Command {
  readonly summary: string;
  readonly help: string;
  readonly options: ParseArgsOptionsConfig;
  readonly run: (values: Values, positionals: readonly string[]) => Promise<number> | number;
}

function portFrom(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const port = env[name];
  if (port === undefined || port === '') return undefined;
  if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65_535) {
    throw new Error(`${name} が 1〜65535 の数ではない: ${port}`);
  }
  return port;
}

/** 検証用に起動するポート。同じ機械で複数のアプリを検証するとき、環境変数で重ならないようにする。 */
export function defaultPort(env: NodeJS.ProcessEnv = process.env): string {
  return portFrom(env, 'ATEMPLATE_PORT') ?? '3100';
}

/** authority のポート。無ければ launch がアプリのポート + 1000 にする。 */
export function authorityPort(env: NodeJS.ProcessEnv = process.env): { readonly authorityPort?: number } {
  const port = portFrom(env, 'ATEMPLATE_AUTHORITY_PORT');
  return port === undefined ? {} : { authorityPort: Number(port) };
}

export function text(values: Values, key: string, fallback: string): string {
  const value = values[key];
  return typeof value === 'string' ? value : fallback;
}

const log = (line: string): void => console.error(`[atemplate] ${line}`);

export function evidenceDir(values: Values, app: string): string {
  return path.resolve(text(values, 'out', path.join(app, '.atemplate', 'evidence', runId())));
}

export function baseUrl(values: Values, app: string): string {
  const url = text(values, 'url', readLaunch(app)?.url ?? '');
  if (url === '') throw new Error('URL が不明。atemplate launch で起動するか --url で指定する。');
  return url;
}

/** ブラウザで動かす検証。立てたインスタンスが要る。 */
const BROWSER_CHECKS = new Set(['two-users', 'matrix', 'limits']);

function isGitRepo(app: string): boolean {
  return existsSync(path.join(app, '.git'));
}

/** 設定にある検証を速い順に並べる。 */
export function planAll(app: string, values: Values): string[] {
  const raw = loadConfig(app).raw;
  const plan = ['refusals', 'bundle'];
  if (raw.routes !== undefined) plan.push('ppr');
  if (existsSync(path.join(app, 'node_modules', '@stayingupwind', 'adapter'))) plan.push('arkor');
  if (Array.isArray(raw.twoUsers) && raw.twoUsers.length > 0) plan.push('two-users');
  if (Array.isArray(raw.matrix) && raw.matrix.length > 0) plan.push('matrix');
  if (Array.isArray(raw.limits) && raw.limits.length > 0) plan.push('limits');
  const skip = new Set(typeof values.skip === 'string' ? values.skip.split(',').map((name) => name.trim()) : []);
  const kept = plan.filter((name) => !skip.has(name));
  if (values['skip-build'] === true) return kept.filter((name) => !['bundle', 'ppr', 'arkor'].includes(name));
  return kept;
}

export const COMMANDS: Record<string, Command> = {
  doctor: {
    summary: 'バージョンと構成を確認し、参照するドキュメントの URL を出力する',
    help: [
      '使い方: atemplate doctor [--app <dir>] [--json]',
      '',
      'Next.js・React・Node・reactive-state・Upwind・pstack のバージョンと構成を確認する。',
      '対応していなければ終了コード 1 で止まる。',
      'インストール済みのバージョンに対応するドキュメントの raw URL も出力する。',
    ].join('\n'),
    options: { app: { type: 'string' }, json: { type: 'boolean' } },
    run(values) {
      const report = doctor({ app: text(values, 'app', process.cwd()) });
      console.log(values.json === true ? JSON.stringify(report, null, 2) : formatReport(report));
      return failed(report) ? 1 : 0;
    },
  },
  rules: {
    summary: 'atemplate/rules の原本を Claude Code・Cursor・Codex の配置先に出力する',
    help: [
      '使い方: atemplate rules [--app <dir>] [--check]',
      '',
      '.claude/rules/atemplate-*.md（paths）、.cursor/rules/atemplate-*.mdc（globs）、AGENTS.md の atemplate の段を書く。',
      '--check は書かずに古いものを出して終了コード 1 にする。',
    ].join('\n'),
    options: { app: { type: 'string' }, check: { type: 'boolean' } },
    run(values) {
      const app = path.resolve(text(values, 'app', process.cwd()));
      const docsBase = doctor({ app }).docs.reactiveState?.base ?? 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/';
      const check = values.check === true;
      const changed = writeRules(app, docsBase, check);
      if (changed.length === 0) console.log('ルールの出力は最新');
      else console.log(`${check ? '古い' : '書いた'}: ${changed.join(', ')}`);
      return check && changed.length > 0 ? 1 : 0;
    },
  },
  upgrade: {
    summary: '対応表に沿ってバージョンを上げ、管理ファイルを 3-way マージで更新する',
    help: [
      '使い方: atemplate upgrade [--app <dir>] [--to <atemplate の ref>] [--local <atemplate のリポジトリ>]',
      '',
      'アプリ生成時のテンプレート（atemplate/manifest.json の atemplateRef）、更新先のテンプレート、アプリの現在のファイルを比較する。',
      '変更されていない管理ファイルは新しいテンプレートに置き換える。変更されたものは git merge-file でマージし、競合したらマーカーを残して終了コード 1。',
      'package.json はテンプレートが持つ依存とスクリプトだけをキーごとに更新する。src/ は変更しない。',
    ].join('\n'),
    options: { app: { type: 'string' }, to: { type: 'string' }, local: { type: 'string' } },
    async run(values) {
      const app = path.resolve(text(values, 'app', process.cwd()));
      const local = typeof values.local === 'string' ? path.resolve(values.local) : undefined;
      const report = await upgrade({ app, to: text(values, 'to', local === undefined ? 'main' : 'local'), ...(local === undefined ? {} : { local }) });
      console.log(formatUpgrade(report));
      return report.files.some((each) => each.result === 'conflict') ? 1 : 0;
    },
  },
  ready: {
    summary: 'push の前に全検証を実行し、通った内容を記録する（pre-push フックが照合する）',
    help: [
      '使い方: atemplate ready [--app <dir>] [--full] [--port <port>]',
      '',
      '最初に、ビルドと reactive dev が書く生成物（.reactive/、生成ルート、AGENTS.md の Next.js の段）を書く。',
      'pnpm check、pnpm build、atemplate verify、atemplate verify formal を順に実行する。',
      'すべて通り、実行の前後で作業ツリーが変わっていなければ .atemplate/passed/<tree>.json に記録する。',
      'pre-push フック（atemplate prepush）は、push するコミットの内容にこの記録があるかを照合する。',
      '',
      '全段が通った記録からの変更が、src/ の外の Markdown、テスト、タグの間の文言だけなら、',
      'two-users・matrix・limits と形式検証を省く（軽い ready）。省いた段と理由は記録の skipped に残る。',
      '判定できないときはすべて実行する。--full は判定せずにすべて実行する。CI は常にすべて実行する。',
      '--port は atemplate verify が起動する reactive dev のポート（既定は環境変数 ATEMPLATE_PORT、無ければ 3100）。',
    ].join('\n'),
    options: { app: { type: 'string' }, full: { type: 'boolean' }, port: { type: 'string' } },
    run(values) {
      return ready(path.resolve(text(values, 'app', process.cwd())), {
        full: values.full === true,
        ...(typeof values.port === 'string' ? { port: values.port } : {}),
      });
    },
  },
  prepush: {
    summary: 'pre-push フック用。push するコミットの内容に atemplate ready の記録があるかを照合する',
    help: [
      '使い方: atemplate prepush [--app <dir>]',
      '',
      'git の pre-push フックから実行する。標準入力は git が渡す <local ref> <local sha> <remote ref> <remote sha> の行。',
      '記録が無ければ終了コード 1 で push を止める。',
    ].join('\n'),
    options: { app: { type: 'string' } },
    run(values) {
      const result = checkPrePush(path.resolve(text(values, 'app', process.cwd())), readFileSync(0, 'utf8'));
      if (result.message !== '') console.error(result.message);
      return result.ok ? 0 : 1;
    },
  },
  typecheck: {
    summary: '消えたルートを参照する Next.js の型を消してから tsgo --noEmit を実行する（pnpm typecheck）',
    help: [
      '使い方: atemplate typecheck [--app <dir>]',
      '',
      '.next/types と .next/dev/types の validator.ts が無いファイルを import していれば、そのフォルダを消す。',
      'ルートを消したり動かしたりした後、古い型で型検査が失敗しないようにする。消した型は次のビルドと next dev が作り直す。',
    ].join('\n'),
    options: { app: { type: 'string' } },
    run(values) {
      const result = typecheck(path.resolve(text(values, 'app', process.cwd())));
      if (result.removed.length > 0) console.error(`[atemplate] ${removedNote(result.removed)}`);
      if (result.output !== '') console.log(result.output);
      return result.ok ? 0 : 1;
    },
  },
  quick: {
    summary: '完了の前に、変更したファイルに関係する高速な検査だけを実行する（フック用）',
    help: [
      '使い方: atemplate quick [--app <dir>] [--hook claude|cursor]',
      '',
      '型検査、変更したファイルの lint、関係するテスト、コンパイラの --check、ルールの出力が最新かを確認する。',
      '--hook claude は通らなければ終了コード 2 で stderr に出す（Claude Code の Stop フック）。',
      '--hook cursor は通らなければ followup_message を出す（Cursor の stop フック）。',
    ].join('\n'),
    options: { app: { type: 'string' }, hook: { type: 'string' } },
    run(values) {
      const app = path.resolve(text(values, 'app', process.cwd()));
      const hook = values.hook === 'claude' || values.hook === 'cursor' ? (values.hook as Hook) : null;
      const docsBase = doctor({ app }).docs.reactiveState?.base ?? 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/';
      return quick(app, hook, docsBase);
    },
  },
  fixture: {
    summary: 'reactive-state の fixture アプリを検証用に作る',
    help: [
      '使い方: atemplate fixture <dir> [--ref <commit>]',
      '',
      'reactive-state を固定したコミットから取ってきて pack し、fixtures/next-project-todo を動くアプリにする。',
      '.atemplate/config.json と .atemplate/verify.json も書く。取ってきたものは ~/.cache/atemplate に置く（ATEMPLATE_CACHE で変えられる）。',
    ].join('\n'),
    options: { ref: { type: 'string' } },
    run(values, positionals) {
      const dir = positionals[0];
      if (dir === undefined) {
        console.error('作る場所を渡す: atemplate fixture <dir>');
        return 2;
      }
      const ref = values.ref;
      const created = createFixture({ dir, log, ...(typeof ref === 'string' ? { ref } : {}) });
      console.log(created);
      return 0;
    },
  },
  launch: {
    summary: 'reactive dev を検証用に起動し、利用可能になるまで待機する',
    help: [
      '使い方: atemplate launch [--app <dir>] [--port 3100] [--fresh]',
      '',
      '--port を省略すると環境変数 ATEMPLATE_PORT、それも無ければ 3100 を使う。authority は ATEMPLATE_AUTHORITY_PORT、無ければ --port + 1000。',
      '',
      '使える状態は GET / が 200 を返し authority が動き出したときとする。',
      '--fresh は .data/authority を削除して seed から再作成する。',
      '同じアプリで 2 つ以上は起動しない。停止は atemplate cleanup で行う。',
    ].join('\n'),
    options: { app: { type: 'string' }, port: { type: 'string' }, fresh: { type: 'boolean' } },
    async run(values) {
      const state = await launch({
        app: text(values, 'app', process.cwd()),
        port: Number(text(values, 'port', defaultPort())),
        ...authorityPort(),
        fresh: values.fresh === true,
      });
      console.log(JSON.stringify(state, null, 2));
      return 0;
    },
  },
  cleanup: {
    summary: 'atemplate launch が起動したプロセスを停止する。検証の記録は削除しない',
    help: '使い方: atemplate cleanup [--app <dir>]\n\nlaunch.json の pid のプロセスグループだけを停止する。プロセス名では停止しない。',
    options: { app: { type: 'string' } },
    run(values) {
      const app = text(values, 'app', process.cwd());
      console.log(stop(app) ? '停止した' : '起動中のプロセスは無い');
      return 0;
    },
  },
  verify: {
    summary: '検証を実行する（doctor / two-users ほか）',
    help: [
      '使い方: atemplate verify [<check>] [--app <dir>] [--url <base>] [--out <dir>] [--only <id>] [--base <ref>] [--skip <check,...>]',
      '',
      '<check> を省略すると設定にある検証をすべて実行する。起動中のインスタンスが無ければ起動し、最後に停止する。',
      '--skip は省略時の全検証から除く検証（atemplate ready の軽い実行が使う）。',
      '起動するポートは --port、環境変数 ATEMPLATE_PORT、3100 の順に決める。atemplate ready もこの環境変数に従う。',
      '',
      '検証:',
      '  doctor      起動中のインスタンスが検証に使えるかを読み取りだけで確認する',
      '  formal      アプリの権限チェックからモデルを生成し TLC で検査する（Java 11 以上が必要。省略時の全検証には含まない）',
      ...Object.entries(VERIFIERS).map(([name, verifier]) => `  ${name.padEnd(11)} ${verifier.summary}`),
      '',
      '設定はアプリの .atemplate/verify.json。証拠は --out（既定は .atemplate/evidence/<時刻>）に残る。',
    ].join('\n'),
    options: {
      app: { type: 'string' },
      url: { type: 'string' },
      out: { type: 'string' },
      only: { type: 'string' },
      dir: { type: 'string' },
      base: { type: 'string' },
      port: { type: 'string' },
      'skip-build': { type: 'boolean' },
      skip: { type: 'string' },
      json: { type: 'boolean' },
    },
    async run(values, positionals) {
      const app = path.resolve(text(values, 'app', process.cwd()));
      const check = positionals[0] ?? 'all';
      if (check === 'doctor') {
        const result = await instanceDoctor(app);
        console.log(result.lines.join('\n'));
        return result.ok ? 0 : 1;
      }
      if (check === 'formal') return runFormal(app);
      const names = check === 'all' ? planAll(app, values) : [check];
      const skipped = typeof values.skip === 'string' ? values.skip.split(',').map((name) => name.trim()) : [];
      const unknown = [...names, ...skipped].find((name) => VERIFIERS[name] === undefined);
      if (unknown !== undefined) {
        console.error(`知らない検証: ${unknown}。atemplate verify --help`);
        return 2;
      }
      const out = evidenceDir(values, app);
      const only = typeof values.only === 'string' ? values.only : undefined;
      const docsBase = doctor({ app }).docs.reactiveState?.base ?? 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/';
      const needsBrowser = names.some((name) => BROWSER_CHECKS.has(name));
      const running = readLaunch(app);
      const launchedHere = needsBrowser && typeof values.url !== 'string' && (running === null || !alive(running.pid));
      if (launchedHere) {
        log('検証用に reactive dev を起動する');
        await launch({ app, port: Number(text(values, 'port', defaultPort())),
        ...authorityPort(), fresh: true });
      }
      const options = check === 'all' && typeof values.base !== 'string' && isGitRepo(app) ? { ...values, base: 'HEAD' } : values;
      let ok = true;
      const data: Record<string, unknown> = {};
      try {
        for (const name of names) {
          const verifier = VERIFIERS[name] as (typeof VERIFIERS)[string];
          const outcome = await verifier.run({ app, config: () => loadConfig(app), url: () => baseUrl(values, app), out, only, options, docsBase });
          data[name] = outcome.data;
          ok &&= outcome.ok;
          if (values.json !== true) console.log(outcome.text);
        }
      } finally {
        if (launchedHere) stop(app);
        removeBuildCopies();
      }
      if (values.json === true) console.log(JSON.stringify(data, null, 2));
      if (names.length > 1) console.log(`${ok ? 'ok  ' : 'FAIL'} atemplate verify: ${names.join(', ')}（証拠: ${out}）`);
      return ok ? 0 : 1;
    },
  },
};
