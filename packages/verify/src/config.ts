/**
 * アプリの .atemplate/verify.json を読む。形が違えばどこが違うかを言って止まる。
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';

export interface Handle {
  readonly role: string;
  readonly name: string;
  readonly exact?: boolean;
}

export type UserAuth =
  | { readonly kind: 'button'; readonly path: string; readonly button: string }
  | { readonly kind: 'storageState'; readonly file: string }
  | { readonly kind: 'anonymous' };

export type Action = 'fill' | 'select';

export interface WriteStep extends Handle {
  readonly action: Action;
  /** fill で入れる文字列。`{value}` は検証ごとの一意な文字列に置き換える。 */
  readonly value?: string;
  /** select で選ぶ選択肢の value。書くたびに今の値と違うものを選び、選択欄の値で届いたかを確かめる。 */
  readonly values?: readonly string[];
}

/** 権限を変える画面の操作。押す・入れる・選ぶ・チェックする。効き目は操作の後の検証で確かめる。 */
export type StepAction = 'click' | 'fill' | 'select' | 'check' | 'uncheck';

export interface Step extends Handle {
  readonly action: StepAction;
  /** fill で入れる文字列と、select で選ぶ選択肢の value。 */
  readonly value?: string;
}

/**
 * 開いているタブのまま、ある人の権限を取り消す。by が path の画面で steps を操作して取り消し、restore で戻す。
 * to が denied なら、取り消した後の値は user のタブに届かず、書き込みも通らない。reader なら、値は届き続け、書き込みだけが通らない。
 */
export interface Revoke {
  readonly user: string;
  readonly by: string;
  readonly to: 'denied' | 'reader';
  readonly path: string;
  readonly steps: readonly Step[];
  readonly restore: readonly Step[];
}

export interface TwoUsersScenario {
  readonly id: string;
  readonly path: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
  readonly denied: readonly string[];
  readonly write: WriteStep;
  readonly timeoutMs: number;
  readonly revoke: Revoke | null;
}

export type Level = 'none' | 'read' | 'write';

export interface MatrixComponent {
  readonly id: string;
  readonly path: string;
  /** どれかが見えれば読める。同じデータを編集用と読み取り用の要素で見せるときは両方を書く。 */
  readonly read: readonly Handle[];
  /** 無ければ書く口の無いコンポーネント。 */
  readonly write: WriteStep | null;
  readonly expect: Readonly<Record<string, Level>>;
  readonly timeoutMs: number;
}

export interface VerifyConfig {
  readonly file: string;
  readonly users: Readonly<Record<string, UserAuth>>;
  readonly twoUsers: readonly TwoUsersScenario[];
  readonly matrix: readonly MatrixComponent[];
  readonly raw: Readonly<Record<string, unknown>>;
}

export class ConfigError extends Error {}

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function str(value: unknown, where: string): string {
  if (typeof value !== 'string' || value === '') throw new ConfigError(`${where} は空でない文字列にする`);
  return value;
}

export function strings(value: unknown, where: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ConfigError(`${where} は文字列の配列にする`);
  }
  return value as string[];
}

export function handle(value: unknown, where: string): Handle {
  if (!isObject(value)) throw new ConfigError(`${where} は { role, name } にする`);
  return {
    role: str(value.role, `${where}.role`),
    name: str(value.name, `${where}.name`),
    ...(typeof value.exact === 'boolean' ? { exact: value.exact } : {}),
  };
}

const ACTIONS: readonly Action[] = ['fill', 'select'];

/**
 * 書き込みは、書いた値が書ける人の画面に届いたかで確かめる。
 * fill は一意な文字列で、select は選択欄の値で確かめる。click・check・uncheck は届いたことを確かめられないので受け付けない。
 */
export function writeStep(value: unknown, where: string): WriteStep {
  const base = handle(value, where);
  const json = value as Json;
  const action = json.action ?? 'fill';
  if (!ACTIONS.includes(action as Action)) {
    throw new ConfigError(
      `${where}.action は ${ACTIONS.join(' / ')} のどれか。書いた値が届いたかを確かめられる操作だけを使う（状態や種別は select と values で書く）`,
    );
  }
  if (action === 'select') {
    const values = strings(json.values, `${where}.values`);
    if (new Set(values).size < 2) {
      throw new ConfigError(`${where}.values に選択肢の value を 2 つ以上書く。書くたびに今の値と違うものを選んで届いたかを確かめる`);
    }
    return { ...base, action, values };
  }
  if (json.value === undefined) throw new ConfigError(`${where}.value が必要`);
  const fill = str(json.value, `${where}.value`);
  if (!fill.includes('{value}')) {
    throw new ConfigError(`${where}.value に {value} を含める。検証ごとの一意な文字列で届いたかを確かめる`);
  }
  return { ...base, action: 'fill', value: fill };
}

const STEP_ACTIONS: readonly StepAction[] = ['click', 'fill', 'select', 'check', 'uncheck'];

function steps(value: unknown, where: string): Step[] {
  if (!Array.isArray(value) || value.length === 0) throw new ConfigError(`${where} に画面の操作を 1 つ以上書く`);
  return value.map((item: unknown, index): Step => {
    const at = `${where}[${index}]`;
    const base = handle(item, at);
    const json = item as Json;
    const action = json.action ?? 'click';
    if (!STEP_ACTIONS.includes(action as StepAction)) throw new ConfigError(`${at}.action は ${STEP_ACTIONS.join(' / ')} のどれか`);
    if (action === 'fill' || action === 'select') return { ...base, action, value: typeof json.value === 'string' ? json.value : str(json.value, `${at}.value`) };
    return { ...base, action: action as StepAction };
  });
}

function revoke(value: unknown, where: string, scenario: { writers: readonly string[]; readers: readonly string[] }, users: Readonly<Record<string, UserAuth>>): Revoke {
  if (!isObject(value)) throw new ConfigError(`${where} は { user, by, to, path, steps, restore } にする`);
  const target = str(value.user, `${where}.user`);
  const by = str(value.by, `${where}.by`);
  for (const [name, field] of [[target, 'user'], [by, 'by']] as const) {
    if (!(name in users)) throw new ConfigError(`${where}.${field} の ${name} が users に無い`);
  }
  if (target === by) throw new ConfigError(`${where}.by は取り消される人（${target}）と別の人にする`);
  if (![...scenario.writers, ...scenario.readers].includes(target)) {
    throw new ConfigError(`${where}.user は writers か readers の人にする。取り消す前に届いていたことを確かめてから取り消す`);
  }
  const to = value.to ?? 'denied';
  if (to !== 'denied' && to !== 'reader') throw new ConfigError(`${where}.to は denied（何も届かない）か reader（読めるが書けない）`);
  if (to === 'reader' && !scenario.writers.includes(target)) {
    throw new ConfigError(`${where}.to が reader のときは user を writers に入れる。書けていたことを確かめてから書く権限を取り消す`);
  }
  if (!scenario.writers.some((name) => name !== target)) {
    throw new ConfigError(`${where} は ${target} のほかに writers が 1 人以上要る。取り消した後に書いた値が届かないことを確かめるため`);
  }
  return { user: target, by, to, path: str(value.path, `${where}.path`), steps: steps(value.steps, `${where}.steps`), restore: steps(value.restore, `${where}.restore`) };
}

function user(value: unknown, where: string, base: string): UserAuth {
  if (!isObject(value)) throw new ConfigError(`${where} は { button } か { storageState } にする`);
  if (value.anonymous === true) return { kind: 'anonymous' };
  if (typeof value.storageState === 'string') return { kind: 'storageState', file: path.resolve(base, value.storageState) };
  return { kind: 'button', path: typeof value.path === 'string' ? value.path : '/', button: str(value.button, `${where}.button`) };
}

export function parseConfig(json: unknown, file: string): VerifyConfig {
  if (!isObject(json)) throw new ConfigError(`${file} はオブジェクトにする`);
  const base = path.dirname(path.dirname(file));
  if (!isObject(json.users)) throw new ConfigError('users が必要');
  const users: Record<string, UserAuth> = {};
  for (const [name, value] of Object.entries(json.users)) users[name] = user(value, `users.${name}`, base);
  const known = (names: readonly string[], where: string): readonly string[] => {
    for (const name of names) if (!(name in users)) throw new ConfigError(`${where} の ${name} が users に無い`);
    return names;
  };
  const list = json.twoUsers ?? [];
  if (!Array.isArray(list)) throw new ConfigError('twoUsers は配列にする');
  const twoUsers = list.map((item: unknown, index): TwoUsersScenario => {
    const where = `twoUsers[${index}]`;
    if (!isObject(item)) throw new ConfigError(`${where} はオブジェクトにする`);
    const writers = known(strings(item.writers, `${where}.writers`), `${where}.writers`);
    const readers = known(strings(item.readers, `${where}.readers`), `${where}.readers`);
    const denied = known(strings(item.denied, `${where}.denied`), `${where}.denied`);
    if (writers.length + readers.length < 2) {
      throw new ConfigError(`${where} は writers と readers を合わせて 2 人以上にする。1 人では届いたことの証拠にならない`);
    }
    const write = writeStep(item.write, `${where}.write`);
    if (write.action !== 'fill') {
      throw new ConfigError(
        `${where}.write は fill にする。two-users は一意な文字列が読める人の全タブに届き、拒否された人に届かないかを調べる。選択欄の権限は matrix で確かめる`,
      );
    }
    return {
      id: str(item.id, `${where}.id`),
      path: str(item.path, `${where}.path`),
      writers,
      readers,
      denied,
      write,
      timeoutMs: typeof item.timeoutMs === 'number' ? item.timeoutMs : 15_000,
      revoke: item.revoke === undefined ? null : revoke(item.revoke, `${where}.revoke`, { writers, readers }, users),
    };
  });
  const matrixList = json.matrix ?? [];
  if (!Array.isArray(matrixList)) throw new ConfigError('matrix は配列にする');
  const matrix = matrixList.map((item: unknown, index): MatrixComponent => {
    const where = `matrix[${index}]`;
    if (!isObject(item)) throw new ConfigError(`${where} はオブジェクトにする`);
    if (!isObject(item.expect)) throw new ConfigError(`${where}.expect は { 人: "none" | "read" | "write" } にする`);
    const expect: Record<string, Level> = {};
    for (const [name, level] of Object.entries(item.expect)) {
      if (!(name in users)) throw new ConfigError(`${where}.expect の ${name} が users に無い`);
      if (level !== 'none' && level !== 'read' && level !== 'write') throw new ConfigError(`${where}.expect.${name} は none / read / write`);
      expect[name] = level;
    }
    const missing = Object.keys(users).filter((name) => !(name in expect));
    if (missing.length > 0) throw new ConfigError(`${where}.expect に ${missing.join(', ')} が無い。全員の期待を先に書く`);
    const write = item.write === undefined ? null : writeStep(item.write, `${where}.write`);
    if (write !== null && !Object.values(expect).includes('write')) {
      throw new ConfigError(`${where} は write があるのに書き込めるユーザーがいない。書き込みを検証するユーザーが必要`);
    }
    return {
      id: str(item.id, `${where}.id`),
      path: str(item.path, `${where}.path`),
      read: Array.isArray(item.read)
        ? item.read.map((each: unknown, at: number) => handle(each, `${where}.read[${at}]`))
        : [handle(item.read, `${where}.read`)],
      write,
      expect,
      timeoutMs: typeof item.timeoutMs === 'number' ? item.timeoutMs : 10_000,
    };
  });
  return { file, users, twoUsers, matrix, raw: json };
}

export function configPath(app: string): string {
  return path.join(path.resolve(app), '.atemplate', 'verify.json');
}

export function loadConfig(app: string): VerifyConfig {
  const file = configPath(app);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new ConfigError(`${file} を読めない: ${String(error)}`);
  }
  return parseConfig(json, file);
}
