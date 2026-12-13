/**
 * Upwind の配布物 `.arkor/` の検証。
 *
 * - ppr: ルートごとの「静的な殻か、殻と動的な部分か、動的か」の期待をビルド結果と比べる。
 *   静的な殻（CDN から配るもの）にカナリアや秘密が入っていないかも調べる。
 * - arkor: bundle.json が指す blob がそろってハッシュが合うか、配るファイル全部に秘密やカナリアが無いか、
 *   ソースマップを配っていないかを調べる。
 *
 * どちらもアプリを一時ディレクトリに写してビルドする（アプリのファイルは変えない）。--dir で既存の .arkor/ を渡せる。
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import { buildCopy, envSecrets, type BundleRules } from './bundle.ts';

export type RouteKind = 'static' | 'partial' | 'dynamic';

interface BlobRef {
  readonly sha256: string;
  readonly byteLength?: number;
  readonly contentType?: string;
}

interface Prerender {
  readonly route: string;
  readonly pathname?: string;
  readonly response?: string;
  readonly compute?: string;
  readonly body?: BlobRef;
}

interface StaticFile {
  readonly pathname: string;
  readonly blob: BlobRef;
}

export interface ArkorBundle {
  readonly v: number;
  readonly buildId?: string;
  readonly deploymentId?: string;
  readonly prerenders: readonly Prerender[];
  readonly staticFiles: readonly StaticFile[];
}

export function loadBundle(dir: string): ArkorBundle {
  const file = path.join(dir, 'bundle.json');
  if (!existsSync(file)) throw new Error(`${file} が無い。Upwind のアダプタでビルドする（pnpm build）。`);
  return JSON.parse(readFileSync(file, 'utf8')) as ArkorBundle;
}

/** prerenders の先頭の項目（response を持つもの）でルートの種類を決める。無いルートは動的。 */
export function routeKinds(bundle: ArkorBundle): Map<string, RouteKind> {
  const kinds = new Map<string, RouteKind>();
  for (const entry of bundle.prerenders) {
    if (entry.response === undefined || kinds.has(entry.route)) continue;
    kinds.set(entry.route, entry.response === 'complete' && entry.compute === 'static' ? 'static' : 'partial');
  }
  return kinds;
}

export interface Finding {
  readonly kind: 'route' | 'canary' | 'secret' | 'pattern' | 'env' | 'missing-blob' | 'hash' | 'source-map';
  readonly what: string;
  readonly where: string;
}

export function checkRoutes(bundle: ArkorBundle, expected: Readonly<Record<string, RouteKind>>): Finding[] {
  const kinds = routeKinds(bundle);
  const findings: Finding[] = [];
  for (const [route, want] of Object.entries(expected)) {
    const got = kinds.get(route) ?? 'dynamic';
    if (got !== want) {
      findings.push({
        kind: 'route',
        what: `期待 ${want}、実際 ${got}`,
        where: route,
      });
    }
  }
  return findings;
}

function blobPath(dir: string, blob: BlobRef): string {
  return path.join(dir, 'blobs', blob.sha256);
}

interface Needles {
  readonly canaries: readonly string[];
  readonly secrets: readonly string[];
  readonly patterns: readonly RegExp[];
  readonly env: ReadonlyArray<{ name: string; value: string }>;
}

function scanText(text: string, where: string, needles: Needles): Finding[] {
  const findings: Finding[] = [];
  for (const canary of needles.canaries) if (text.includes(canary)) findings.push({ kind: 'canary', what: canary, where });
  for (const secret of needles.secrets) if (text.includes(secret)) findings.push({ kind: 'secret', what: secret, where });
  for (const pattern of needles.patterns) {
    const match = pattern.exec(text);
    if (match !== null) findings.push({ kind: 'pattern', what: `${pattern.source} → ${match[0].slice(0, 40)}`, where });
  }
  for (const { name, value } of needles.env) if (text.includes(value)) findings.push({ kind: 'env', what: name, where });
  return findings;
}

/** 静的な殻（prerender の本文と、そのルートの続きの blob）を調べる。 */
export function scanShells(bundle: ArkorBundle, dir: string, needles: Needles): Finding[] {
  const findings: Finding[] = [];
  for (const entry of bundle.prerenders) {
    if (entry.body === undefined) continue;
    const file = blobPath(dir, entry.body);
    if (!existsSync(file)) continue;
    findings.push(...scanText(readFileSync(file, 'utf8'), `静的シェル ${entry.route}（${entry.body.sha256.slice(0, 12)}）`, needles));
  }
  return findings;
}

export function checkIntegrity(bundle: ArkorBundle, dir: string): Finding[] {
  const findings: Finding[] = [];
  const blobs: Array<[BlobRef, string]> = [
    ...bundle.prerenders.filter((entry) => entry.body !== undefined).map((entry): [BlobRef, string] => [entry.body as BlobRef, `prerender ${entry.route}`]),
    ...bundle.staticFiles.map((file): [BlobRef, string] => [file.blob, file.pathname]),
  ];
  for (const [blob, where] of blobs) {
    const file = blobPath(dir, blob);
    if (!existsSync(file)) {
      findings.push({ kind: 'missing-blob', what: blob.sha256, where });
      continue;
    }
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (hash !== blob.sha256) findings.push({ kind: 'hash', what: `${blob.sha256.slice(0, 12)} の内容のハッシュが ${hash.slice(0, 12)}`, where });
  }
  for (const file of bundle.staticFiles) {
    if (file.pathname.endsWith('.map')) findings.push({ kind: 'source-map', what: 'ソースマップを配っている。ソースがそのまま読める', where: file.pathname });
  }
  return findings;
}

export function scanStaticFiles(bundle: ArkorBundle, dir: string, needles: Needles): Finding[] {
  const findings: Finding[] = [];
  for (const file of bundle.staticFiles) {
    const full = blobPath(dir, file.blob);
    if (!existsSync(full) || !/text|javascript|json|css|html|svg/.test(file.blob.contentType ?? '')) continue;
    findings.push(...scanText(readFileSync(full, 'utf8'), file.pathname, needles));
  }
  return findings;
}

export function needlesFrom(raw: Readonly<Record<string, unknown>>, rules: BundleRules, app: string): Needles {
  const canaries = Array.isArray(raw.canaries) ? raw.canaries.filter((each): each is string => typeof each === 'string') : [];
  return {
    canaries: canaries.filter((each) => !rules.secrets.includes(each)),
    secrets: rules.secrets,
    patterns: rules.patterns.map((pattern) => new RegExp(pattern)),
    env: envSecrets(app, rules.envFiles),
  };
}

export function expectedRoutes(raw: Readonly<Record<string, unknown>>): Record<string, RouteKind> {
  const routes = raw.routes;
  if (routes === undefined) return {};
  if (typeof routes !== 'object' || routes === null || Array.isArray(routes)) throw new Error('routes は { "/path": "static" | "partial" | "dynamic" } にする');
  const out: Record<string, RouteKind> = {};
  for (const [route, kind] of Object.entries(routes)) {
    if (kind !== 'static' && kind !== 'partial' && kind !== 'dynamic') throw new Error(`routes.${route} は static / partial / dynamic`);
    out[route] = kind;
  }
  return out;
}

const builds = new Map<string, string>();

/** 1 回の verify でビルドは 1 度にする。ソースマップを付けないビルドの .arkor/ を返す。 */
export function arkorDir(app: string, given: string | undefined, log: (line: string) => void): string {
  if (given !== undefined) return path.resolve(given);
  const cached = builds.get(app);
  // removeBuildCopies で消した写しは使わない。
  if (cached !== undefined && existsSync(cached)) return cached;
  const copy = buildCopy(app, log, { sourceMaps: false });
  const dir = path.join(copy, '.arkor');
  builds.set(app, dir);
  return dir;
}

export interface ArkorResult {
  readonly ok: boolean;
  readonly findings: readonly Finding[];
  readonly dir: string;
  readonly routes: Readonly<Record<string, RouteKind>>;
}

export function formatArkor(name: string, result: ArkorResult): string {
  const lines = [`${result.ok ? 'ok  ' : 'FAIL'} ${name}: ${result.findings.length} 件（${result.dir}）`];
  for (const [route, kind] of Object.entries(result.routes)) lines.push(`    ルート ${route}: ${kind}`);
  for (const finding of result.findings) lines.push(`    FAIL ${finding.kind} ${finding.what}（${finding.where}）`);
  return lines.join('\n');
}
