import type { VerifyConfig } from './config.ts';
import path from 'node:path';

import { arkorDir, checkIntegrity, checkRoutes, expectedRoutes, formatArkor, loadBundle, needlesFrom, routeKinds, scanShells, scanStaticFiles } from './arkor.ts';
import { evidence } from './browser.ts';
import { buildWithSourceMaps, formatBundle, loadRules, scanStatic } from './bundle.ts';
import { formatLimits, runLimits } from './limits.ts';
import { formatMatrix, runMatrix } from './matrix.ts';
import { checkRefusals, formatRefusals } from './refusals.ts';
import { formatTwoUsers, runTwoUsers } from './two-users.ts';

export interface VerifyContext {
  readonly app: string;
  readonly config: () => VerifyConfig;
  readonly url: () => string;
  readonly out: string;
  readonly only: string | undefined;
  readonly options: Readonly<Record<string, string | boolean | string[] | undefined>>;
  /** 入っている reactive-state の版のドキュメントの根。doctor が決める。 */
  readonly docsBase: string;
}

export interface Outcome {
  readonly ok: boolean;
  readonly text: string;
  readonly data: unknown;
}

export interface Verifier {
  readonly summary: string;
  readonly run: (context: VerifyContext) => Promise<Outcome>;
}

export const VERIFIERS: Record<string, Verifier> = {
  'two-users': {
    summary: '2 ユーザー × 2 タブで、許可されたユーザーにだけ更新が届くか（revoke があれば取り消した後も）を検証する',
    async run(context) {
      const results = await runTwoUsers(context.config(), context.url(), context.out, context.only);
      if (results.length === 0) return { ok: false, text: 'twoUsers のシナリオが無い', data: results };
      return { ok: results.every((each) => each.ok), text: formatTwoUsers(results), data: results };
    },
  },
  matrix: {
    summary: '権限マトリクスの全組み合わせを画面操作と再送で検証する',
    async run(context) {
      const results = await runMatrix(context.config(), context.url(), context.out, context.only);
      if (results.length === 0) return { ok: false, text: 'matrix が無い', data: results };
      return { ok: results.every((each) => each.ok), text: formatMatrix(results), data: results };
    },
  },
  bundle: {
    summary: 'ブラウザに配る JS にサーバーのモジュールと秘密が無いかを調べる',
    async run(context) {
      const config = context.config();
      const rules = loadRules(config.raw);
      const dir = context.options.dir;
      const log = (line: string): void => console.error(`[atemplate] ${line}`);
      const built = typeof dir === 'string' ? null : buildWithSourceMaps(context.app, log);
      const staticDir = typeof dir === 'string' ? path.resolve(dir) : path.join(built as string, '.next', 'static');
      const result = scanStatic(staticDir, built ?? context.app, rules, context.app);
      evidence(path.join(context.out, 'bundle')).json('result.json', result);
      if (result.scanned.maps === 0 && typeof dir !== 'string') {
        return { ok: false, text: `${formatBundle(result)}\n  ソースマップが無い。どのモジュールが含まれたかを確認できない。`, data: result };
      }
      return { ok: result.ok, text: formatBundle(result), data: result };
    },
  },
  limits: {
    summary: '上限ちょうどは成功し、1 つ超えると所定のエラーコードで拒否されるかを検証する',
    async run(context) {
      const results = await runLimits(context.config(), context.app, context.url(), context.out, context.only);
      if (results.length === 0) return { ok: false, text: 'limits が無い', data: results };
      return { ok: results.every((each) => each.ok), text: formatLimits(results), data: results };
    },
  },
  refusals: {
    summary: 'コンパイラの拒否と古い生成物と、基準からの差分の回避策を調べる',
    async run(context) {
      const base = typeof context.options.base === 'string' ? context.options.base : null;
      const result = checkRefusals(context.app, base);
      evidence(path.join(context.out, 'refusals')).json('result.json', result);
      return { ok: result.ok, text: formatRefusals(result, context.docsBase), data: result };
    },
  },
  ppr: {
    summary: 'ルートごとの静的シェルか動的かの期待をビルド結果と比較し、静的シェル内のカナリアを検査する',
    async run(context) {
      const config = context.config();
      const log = (line: string): void => console.error(`[atemplate] ${line}`);
      const dir = arkorDir(context.app, typeof context.options.dir === 'string' ? context.options.dir : undefined, log);
      const bundle = loadBundle(dir);
      const expected = expectedRoutes(config.raw);
      const needles = needlesFrom(config.raw, loadRules(config.raw), context.app);
      const findings = [...checkRoutes(bundle, expected), ...scanShells(bundle, dir, needles)];
      const result = { ok: findings.length === 0 && Object.keys(expected).length > 0, findings, dir, routes: Object.fromEntries(routeKinds(bundle)) };
      evidence(path.join(context.out, 'ppr')).json('result.json', result);
      const text = Object.keys(expected).length === 0 ? `${formatArkor('ppr', result)}\n  routes の期待が無い。.atemplate/verify.json に書く。` : formatArkor('ppr', result);
      return { ok: result.ok, text, data: result };
    },
  },
  arkor: {
    summary: '.arkor/ の blob がそろいハッシュが合い、配るファイルに秘密とカナリアとソースマップが無いかを調べる',
    async run(context) {
      const config = context.config();
      const log = (line: string): void => console.error(`[atemplate] ${line}`);
      const dir = arkorDir(context.app, typeof context.options.dir === 'string' ? context.options.dir : undefined, log);
      const bundle = loadBundle(dir);
      const needles = needlesFrom(config.raw, loadRules(config.raw), context.app);
      const findings = [...checkIntegrity(bundle, dir), ...scanShells(bundle, dir, needles), ...scanStaticFiles(bundle, dir, needles)];
      const result = { ok: findings.length === 0, findings, dir, routes: {} };
      evidence(path.join(context.out, 'arkor')).json('result.json', result);
      return { ok: result.ok, text: formatArkor('arkor', result), data: result };
    },
  },
};
