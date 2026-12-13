/**
 * アプリ用の TLA+ モデルを作る。
 *
 * モデルの中身:
 * - 状態: db.ts の表ごとに 1 つの変数。最初は seed の行。
 * - 環境の動き: サーバー部が読む表の行を消す。条件で読む真偽値のフィールドを切り替える。
 *   (メンバーを外すことや編集権限を外すことを表す)
 * - 書き込み: setter を使うコンポーネントごとに作る。どの利用者がどの props で書いても扱う。
 *   authority の再生 (サーバー部を今の状態で動かす) が通れば書き込みが通る。
 *   役割の表を使う期待では 'use server' のサーバー操作の書き込みも作る。
 * - 期待の書き方は 2 つ。
 *   ヘルパーの期待: 表ごとに書き込みに要るはずの権限ヘルパーを名前で指す (reactive-state の fixture)。
 *   役割の表の期待: 持ち主と書けるメンバーと読むだけのメンバーとそれ以外の 4 つの役割ごとに
 *   できることを書く。表ごとに要る行い (例: edit) を書く (create-atemplate の雛形)。
 * - 性質:
 *   WritesFollowRule: 通った書き込みは期待も許す。
 *   RemovedMemberCannotWrite: 通った書き込みの書き手はその範囲の持ち主かメンバーである。
 *   OwnerOnlyWrites (役割の表): 持ち主だけができる行いの書き込みは持ち主だけが通す。
 *   DomainMatchesTable (役割の表と decisions): domain の関数の判断が今の状態の役割の表と同じ。
 *
 * 使い方: node formal/src/app-model/generate.ts --src <アプリの src> --expect <expect.json> [--out <dir>]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';

import ts from 'typescript';

import { type Component, type Database, FunctionIndex, type Operation, parse, reactiveComponents, readComponent, readDatabase, readOperations, sourceFiles } from './extract.ts';
import { asBool, newContext, type Scope, tableVar, tlaString, translateExpression, translateFunction, translateStatements, type Type, type Typed, unsupported, UnsupportedError, USER, VALUE } from './translate.ts';

/** flag で役割を決めるときの役割。role で決めるときは owner と none とフィールドの値が役割になる。 */
export const ROLES = ['owner', 'editor', 'reader', 'none'] as const;
export type Role = string;

export interface HelperRule {
  readonly helper: string;
  readonly args: readonly string[];
}

export interface AppExpectation {
  /** ヘルパーの期待: writes のヘルパーを探すモジュール。src からのパス。 */
  readonly permissions?: string;
  /** db.ts。src からのパス。 */
  readonly database?: string;
  /** どの表にも出てこない利用者の名前。 */
  readonly outsider?: string;
  readonly scope: {
    readonly owner: { readonly table: string; readonly user: string };
    /**
     * 役割の表の期待では flag か role のどちらかを書く。
     * flag は真偽値のフィールドで、真なら editor、偽なら reader。role は文字列のフィールドで、値がそのまま役割の名前になる。
     */
    readonly member: { readonly table: string; readonly user: string; readonly scope: string; readonly flag?: string; readonly role?: string };
    /** 表ごとに行がどの範囲 (owner の表の id) に属するかを示すフィールド。 */
    readonly of: Readonly<Record<string, string>>;
  };
  /** 表ごとに書き込みに要るもの。ヘルパーの期待ではヘルパーと引数。役割の表の期待では行いの名前。 */
  readonly writes: Readonly<Record<string, HelperRule | string>>;
  /** 役割の表の期待: 役割 -> 行い -> できるか。 */
  readonly roles?: Readonly<Record<Role, Readonly<Record<string, boolean>>>>;
  /** decisions の関数を探すモジュール。src からのパス。 */
  readonly domain?: string;
  /** 行い -> domain の関数で判断を書いた式。actor と project と membership を使える。 */
  readonly decisions?: Readonly<Record<string, string>>;
}

export const PROPERTIES = ['WritesFollowRule', 'RemovedMemberCannotWrite', 'OwnerOnlyWrites', 'DomainMatchesTable'] as const;
export type Property = (typeof PROPERTIES)[number];

/** 期待が確かめる性質。 */
export function propertiesOf(expectation: AppExpectation): Property[] {
  if (expectation.roles === undefined) return ['WritesFollowRule', 'RemovedMemberCannotWrite'];
  return ['WritesFollowRule', 'RemovedMemberCannotWrite', 'OwnerOnlyWrites', ...(expectation.decisions === undefined ? [] : ['DomainMatchesTable' as const])];
}

export interface CoveredWrite {
  readonly component: string;
  readonly file: string;
  readonly line: number;
  readonly table: string;
  readonly field: string;
  readonly via: string;
  /** サーバー部が呼ぶ権限の関数。 */
  readonly guards: readonly string[];
}

export interface GeneratedModel {
  readonly tla: string;
  readonly cfg: string;
  readonly covered: readonly CoveredWrite[];
  readonly users: readonly string[];
  /** 検証の対象外にした文 (forbidden() でない throw の訳せない条件)。src からのパスで書く。 */
  readonly abstracted: readonly string[];
}

function seedValue(value: string | boolean | number): string {
  if (typeof value === 'string') return tlaString(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value);
}

function defaultValue(kind: 'text' | 'boolean' | 'integer'): string {
  return kind === 'text' ? '""' : kind === 'boolean' ? 'FALSE' : '0';
}

function seedDefinition(database: Database, table: string): string {
  const rows = database.seed.get(table) ?? new Map();
  const fields = database.schema.tables.get(table) ?? new Map();
  if (rows.size === 0) return `[i \\in {} |-> Null]`;
  const records = [...rows].map(([id, row]) => {
    const cells = [`id |-> ${tlaString(id)}`, ...[...fields].map(([field, kind]) => `${field} |-> ${row[field] === undefined ? defaultValue(kind) : seedValue(row[field])}`)];
    return `i = ${tlaString(id)} -> [${cells.join(', ')}]`;
  });
  const ids = [...rows.keys()].map(tlaString).join(', ');
  return `[i \\in {${ids}} |->\n    CASE ${records.join('\n      [] ')}]`;
}

/** 文の中で呼ぶ権限の関数 (async の関数) の名前。 */
function guardNames(statements: readonly ts.Statement[], index: FunctionIndex): string[] {
  const names: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      try {
        if (index.lookup(node, node.expression.text)?.async === true) names.push(node.expression.text);
      } catch (error) {
        if (!(error instanceof UnsupportedError)) throw error;
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const statement of statements) visit(statement);
  return names;
}

function safeName(text: string): string {
  return text.replace(/[^A-Za-z0-9]/g, '_');
}

export interface GenerateInput {
  readonly srcDir: string;
  readonly expectation: AppExpectation;
  /** ファイルの中身を差し替える (壊した版のため)。src からのパス -> 中身。 */
  readonly overrides?: Readonly<Record<string, string>>;
  readonly only?: readonly Property[];
  readonly moduleName?: string;
}

/** 書き込みの action の材料。 */
interface WriteAction {
  readonly name: string;
  readonly comment: string;
  /** 量化する引数 (u の後ろ)。 */
  readonly params: readonly string[];
  readonly guard: string;
  readonly table: string;
  readonly field: string;
  readonly component: string;
  /** 行の id。insert かサーバー操作なら null。 */
  readonly rid: string | null;
  /** サーバー操作の update と delete: 書き込む行の id の集まり。 */
  readonly rids?: string | undefined;
  /** insert のときの範囲。 */
  readonly scope: string | null;
  /** 範囲の根の表 (scope.owner の表) への insert のときの、新しい行の持ち主の値。 */
  readonly owner?: string;
}

type MemberRole = { readonly kind: 'flag'; readonly field: string } | { readonly kind: 'role'; readonly field: string; readonly names: readonly string[] };

function checkRoles(expectation: AppExpectation): {
  roles: Readonly<Record<Role, Readonly<Record<string, boolean>>>>;
  names: readonly string[];
  actions: string[];
  member: MemberRole;
} {
  const roles = expectation.roles;
  if (roles === undefined) throw new UnsupportedError('roles が無い');
  const { flag, role } = expectation.scope.member;
  if ((flag === undefined) === (role === undefined)) {
    throw new UnsupportedError('roles を使うときは scope.member に flag (書けるメンバーかを示す真偽値のフィールド) か role (役割の名前を持つ文字列のフィールド) のどちらかを書く');
  }
  const names = Object.keys(roles).sort();
  let member: MemberRole;
  if (flag !== undefined) {
    if (names.join(',') !== [...ROLES].sort().join(',')) throw new UnsupportedError(`flag のときの roles の役割は ${ROLES.join(' ')} の 4 つにする (今は ${names.join(' ')})`);
    member = { kind: 'flag', field: flag };
  } else {
    const memberRoles = names.filter((name) => name !== 'owner' && name !== 'none');
    if (!names.includes('owner') || !names.includes('none') || memberRoles.length === 0) {
      throw new UnsupportedError(`role のときの roles は owner と none と、${role} の値になる役割を 1 つ以上にする (今は ${names.join(' ')})`);
    }
    member = { kind: 'role', field: role as string, names: memberRoles };
  }
  const actions = Object.keys(roles.owner ?? {}).sort();
  for (const name of names) {
    if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name)) throw new UnsupportedError(`役割の名前 ${name} は英数字にする`);
    const row = roles[name] ?? {};
    if (Object.keys(row).sort().join(',') !== actions.join(',')) throw new UnsupportedError(`roles.${name} の行いが roles.owner と違う`);
    for (const [action, allowed] of Object.entries(row)) {
      if (typeof allowed !== 'boolean') throw new UnsupportedError(`roles.${name}.${action} は true か false にする`);
      if (!/^[A-Za-z][A-Za-z0-9]*$/.test(action)) throw new UnsupportedError(`行いの名前 ${action} は英数字にする`);
    }
  }
  return { roles, names, actions, member };
}

export function generateAppModel(input: GenerateInput): GeneratedModel {
  const { srcDir, expectation } = input;
  const moduleName = input.moduleName ?? 'AppPermissions';
  const overrides = new Map(Object.entries(input.overrides ?? {}).map(([file, text]) => [path.join(srcDir, file), text]));
  const index = new FunctionIndex(srcDir, overrides);
  const databaseFile = path.join(srcDir, expectation.database ?? 'db.ts');
  const database = readDatabase(databaseFile, overrides.get(databaseFile));
  const context = newContext(database.schema, (node, name) => index.lookup(node, name), (node, name) => index.constant(node, name));
  const roleMode = expectation.roles === undefined ? null : checkRoles(expectation);
  const { owner, member } = expectation.scope;
  const guards: string[] = [];
  const writes: WriteAction[] = [];
  const covered: CoveredWrite[] = [];

  /** 使われる引数だけを量化する。 */
  const usedParams = (names: readonly string[], codes: readonly string[]): string[] =>
    names.filter((name) => codes.some((code) => new RegExp(`\\bp_${name}\\b`).test(code)));

  for (const file of reactiveComponents(srcDir)) {
    const component: Component | null = readComponent(srcDir, file, index.source(file));
    if (component === null || component.writes.length === 0) continue;
    const scope: Scope = { vars: new Map(), refs: new Map(), actingUser: 'u' };
    for (const prop of component.props) scope.vars.set(prop, { code: `p_${prop}`, type: VALUE });
    const guard = translateStatements(component.serverPart, scope, context);
    const writeIds = component.writes.map((write) => {
      if (!database.schema.tables.has(write.table)) throw new UnsupportedError(`${file}:${write.line}: db.ts に ${write.table} が無い`);
      if (write.ref !== null) {
        const ref = scope.refs.get(write.ref);
        if (ref === undefined) throw new UnsupportedError(`${file}:${write.line}: ${write.ref} をサーバー部で宣言していない`);
        return ref.id.code;
      }
      return translateExpression(write.id, scope, context).code;
    });
    const used = usedParams(component.props, [guard.code, ...writeIds]);
    const params = ['u', ...used.map((prop) => `p_${prop}`)];
    const guardName = `G_${safeName(component.name)}`;
    const relative = path.relative(srcDir, file);
    guards.push(`\\* ${relative} のサーバー部\n${guardName}(${params.join(', ')}) ==\n  ${guard.code}`);
    const names = guardNames(component.serverPart, index);
    component.writes.forEach((write, position) => {
      writes.push({
        name: `W_${safeName(component.name)}_${write.field}_${position + 1}`,
        comment: `${relative}:${write.line} ${write.via} が ${write.table}.${write.field} に書く`,
        params: used,
        guard: `${guardName}(${params.join(', ')}).ok`,
        table: write.table,
        field: write.field,
        component: component.name,
        rid: writeIds[position] as string,
        scope: null,
      });
      covered.push({ component: component.name, file: relative, line: write.line, table: write.table, field: write.field, via: write.via, guards: names });
    });
  }

  if (roleMode !== null) {
    for (const file of sourceFiles(srcDir)) {
      const operations: Operation[] = readOperations(file, index.source(file));
      for (const operation of operations) {
        const relative = path.relative(srcDir, file);
        operation.writes.forEach((write, position) => {
          if (!database.schema.tables.has(write.table)) throw new UnsupportedError(`${file}:${write.line}: db.ts に ${write.table} が無い`);
          const suffix = operation.writes.length === 1 ? '' : `_${position + 1}`;
          const valueOf = (field: string): ts.Expression | null => {
            const property = write.values?.properties.find((each) => each.name !== undefined && ts.isIdentifier(each.name) && each.name.text === field);
            if (property === undefined) return null;
            return ts.isShorthandPropertyAssignment(property) ? property.name : ts.isPropertyAssignment(property) ? property.initializer : null;
          };
          let insertField: { kind: 'owner' | 'scope'; field: string } | null = null;
          if (write.id === null && write.table === owner.table) {
            // 範囲の根の行を作る。新しい範囲には役割がまだ無いので、作った人が持ち主になることを確かめる。
            insertField = { kind: 'owner', field: owner.user };
          } else if (write.id === null) {
            const field = expectation.scope.of[write.table];
            if (field === undefined) throw new UnsupportedError(`expect.json の scope.of に ${write.table} が無い`);
            insertField = { kind: 'scope', field };
          }
          if (insertField !== null && valueOf(insertField.field) === null) {
            const what = insertField.kind === 'owner' ? '持ち主' : '範囲';
            throw new UnsupportedError(`${file}:${write.line}: ${operation.name} の insert に${what}のフィールド ${insertField.field} が無い`);
          }
          // 権限の確認を通った後の値 (書き込む行の id の集まりか、insert の範囲か持ち主) を確認の答えの val にする。
          // 確認の中で宣言した名前を使えるように、確認の文の最後で訳す。
          const tail = (scope: Scope): Typed => {
            if (insertField !== null) {
              const value = translateExpression(valueOf(insertField.field) as ts.Expression, scope, context);
              return { code: `[${insertField.kind} |-> ${value.code}]`, type: VALUE };
            }
            const id = write.id as ts.Expression;
            if (write.loop === null) return { code: `[rids |-> {${translateExpression(id, scope, context).code}}]`, type: VALUE };
            const rows = translateExpression(write.loop.rows, scope, context);
            if (rows.type.kind !== 'rows') unsupported(write.loop.rows, `${write.loop.via} で回すのは await db.<表>.findMany(...) の答えだけ`);
            const row = `x${context.counter.value += 1}`;
            const inner: Scope = { ...scope, vars: new Map(scope.vars).set(write.loop.name, { code: row, type: { kind: 'row', table: rows.type.table } }) };
            return { code: `[rids |-> {${translateExpression(id, inner, context).code} : ${row} \\in ${rows.code}}]`, type: VALUE };
          };
          const scope: Scope = { vars: new Map(), refs: new Map(), actingUser: 'u' };
          for (const param of operation.params) scope.vars.set(param, { code: `p_${param}`, type: VALUE });
          const guard = translateStatements(write.guard, scope, context, tail);
          const used = usedParams(operation.params, [guard.code]);
          const params = ['u', ...used.map((param) => `p_${param}`)];
          const guardName = `O_${safeName(operation.name)}${suffix}`;
          guards.push(`\\* ${relative}:${write.line} のサーバー操作 ${operation.name} の権限の確認。val は書き込む行か範囲\n${guardName}(${params.join(', ')}) ==\n  ${guard.code}`);
          const call = `${guardName}(${params.join(', ')})`;
          writes.push({
            name: `W_${safeName(operation.name)}_${write.method}${suffix}`,
            comment: `${relative}:${write.line} ${operation.name} が ${write.table} に ${write.method} する${write.loop === null ? '' : ` (${write.loop.via} で ${write.loop.name} ごとに)`}`,
            params: used,
            guard: `${call}.ok /\\ ${call}.val # Null`,
            table: write.table,
            field: `(${write.method})`,
            component: operation.name,
            rid: null,
            rids: insertField === null ? `${call}.val.rids` : undefined,
            scope: insertField?.kind === 'scope' ? `${call}.val.scope` : null,
            ...(insertField?.kind === 'owner' ? { owner: `${call}.val.owner` } : {}),
          });
          covered.push({ component: operation.name, file: relative, line: write.line, table: write.table, field: `(${write.method})`, via: write.method, guards: guardNames(write.guard, index) });
        });
      }
    }
  }
  if (covered.length === 0) throw new UnsupportedError(`${srcDir}: setter を使うコンポーネントが無い`);

  const writtenTables = [...new Set(covered.map((write) => write.table))].sort();
  const rules: string[] = [];
  for (const table of writtenTables) {
    const rule = expectation.writes[table];
    if (rule === undefined) throw new UnsupportedError(`expect.json の writes に ${table} が無い (${covered.find((write) => write.table === table)?.file} が書く)`);
    const scopeField = expectation.scope.of[table];
    if (scopeField === undefined) throw new UnsupportedError(`expect.json の scope.of に ${table} が無い`);
    rules.push(`Scope_${table}(rec) == rec.${scopeField}`);
    if (roleMode !== null) {
      if (typeof rule !== 'string' || !roleMode.actions.includes(rule)) throw new UnsupportedError(`expect.json の writes.${table} は roles の行いの名前 (${roleMode.actions.join(' ')}) にする`);
      rules.push(`Action_${table} == ${tlaString(rule)}`);
      // フィールドごとの行い ("表.フィールド")。表の行いより優先する。
      for (const field of [...new Set(covered.filter((write) => write.table === table).map((write) => write.field))].sort()) {
        const fieldRule = expectation.writes[`${table}.${field}`];
        if (fieldRule === undefined) continue;
        if (typeof fieldRule !== 'string' || !roleMode.actions.includes(fieldRule)) throw new UnsupportedError(`expect.json の writes.${table}.${field} は roles の行いの名前 (${roleMode.actions.join(' ')}) にする`);
        rules.push(`Action_${table}_${safeName(field)} == ${tlaString(fieldRule)}`);
      }
    } else {
      if (typeof rule === 'string') throw new UnsupportedError(`expect.json の writes.${table} に行いの名前を書くときは roles が要る`);
      if (expectation.permissions === undefined) throw new UnsupportedError('expect.json に permissions が無い');
      const permissions = path.join(srcDir, expectation.permissions);
      const source = index.source(permissions);
      const decl = index.lookup(source, rule.helper);
      if (decl === undefined || !decl.async) throw new UnsupportedError(`${expectation.permissions} に async の権限ヘルパー ${rule.helper} が無い`);
      const helper = translateFunction(decl, [USER, ...rule.args.map((): Type => VALUE)], context);
      if (helper.actor) throw new UnsupportedError(`${rule.helper} は中で requireUser() を呼ぶ。期待の表のヘルパーは利用者を引数で受ける`);
      rules.push(`Rule_${table}(u, rec) == ${helper.op}([id |-> u]${rule.args.map((arg) => `, rec.${arg}`).join('')}).ok`);
    }
  }

  context.readTables.add(member.table);
  if (roleMode?.member.kind === 'flag') context.readBooleans.add(`${member.table}.${roleMode.member.field}`);
  if (roleMode?.member.kind === 'role') {
    const { field, names } = roleMode.member;
    for (const [id, row] of database.seed.get(member.table) ?? new Map()) {
      if (!names.includes(String(row[field]))) {
        throw new UnsupportedError(`seed の ${member.table}.${id} の ${field} (${String(row[field])}) が roles に無い。roles には ${names.join(' ')} がある`);
      }
    }
  }
  context.userFields.add(`${owner.table}.${owner.user}`);
  context.userFields.add(`${member.table}.${member.user}`);

  const members = tableVar(member.table);
  const owners = tableVar(owner.table);
  const roleDefinitions: string[] = [];
  if (roleMode !== null) {
    const { roles, names, actions } = roleMode;
    const allowed = (role: string, action: string): boolean => roles[role]?.[action] === true;
    roleDefinitions.push(
      `\\* 役割の表 (expect.json の roles)`,
      `Roles == [${names.map((role) => `${role} |-> [${actions.map((action) => `${action} |-> ${allowed(role, action) ? 'TRUE' : 'FALSE'}`).join(', ')}]`).join(',\n          ')}]`,
      `\\* 持ち主だけができる行い`,
      `OwnerOnly == {${actions.filter((action) => allowed('owner', action) && names.every((role) => role === 'owner' || !allowed(role, action))).map(tlaString).join(', ')}}`,
      `MemberRow(u, s) == First({${members}[m] : m \\in {k \\in DOMAIN ${members} : ${members}[k].${member.user} = u /\\ ${members}[k].${member.scope} = s}})`,
      `\\* 今の状態での u の範囲 s での役割`,
      `Role(u, s) ==`,
      `  IF Get(${owners}, s) # Null /\\ Get(${owners}, s).${owner.user} = u THEN "owner"`,
      `  ELSE IF MemberRow(u, s) = Null THEN "none"`,
      roleMode.member.kind === 'flag' ? `  ELSE IF MemberRow(u, s).${roleMode.member.field} THEN "editor" ELSE "reader"` : `  ELSE MemberRow(u, s).${roleMode.member.field}`,
      ``,
    );
  }

  const decisionDefinitions: string[] = [];
  const decisionChecks: string[] = [];
  if (roleMode !== null && expectation.decisions !== undefined) {
    if (expectation.domain === undefined) throw new UnsupportedError('decisions を使うときは domain (関数のモジュール) が要る');
    const domainFile = path.join(srcDir, expectation.domain);
    index.source(domainFile);
    for (const [action, text] of Object.entries(expectation.decisions)) {
      if (!roleMode.actions.includes(action)) throw new UnsupportedError(`decisions.${action} は roles に無い行い`);
      const name = `${domainFile}#decisions.${action}`;
      index.alias(name, domainFile);
      const source = parse(name, text);
      const [statement] = source.statements;
      if (source.statements.length !== 1 || statement === undefined || !ts.isExpressionStatement(statement)) throw new UnsupportedError(`decisions.${action} は式 1 つで書く`);
      const scope: Scope = {
        vars: new Map([
          ['actor', { code: '[id |-> u]', type: USER }],
          ['project', { code: `Get(${owners}, s)`, type: { kind: 'row', table: owner.table } }],
          ['membership', { code: 'MemberRow(u, s)', type: { kind: 'row', table: member.table } }],
        ]),
        refs: new Map(),
        actingUser: 'u',
      };
      const decision = translateExpression(statement.expression, scope, context);
      decisionDefinitions.push(`\\* decisions.${action}: ${text}`, `Decision_${action}(u, s) == ${asBool(decision)}`, '');
      decisionChecks.push(`Decision_${action}(u, s) = Roles[Role(u, s)].${action}`);
    }
  }

  const tables = [...database.schema.tables.keys()];
  const userFields = [...context.userFields].sort();
  const users = new Set<string>();
  for (const field of userFields) {
    const [table, name] = field.split('.') as [string, string];
    for (const row of database.seed.get(table)?.values() ?? []) {
      const value = row[name];
      if (typeof value === 'string') users.add(value);
    }
  }
  users.add(expectation.outsider ?? 'outsider');
  const ids = new Set<string>();
  for (const rows of database.seed.values()) for (const id of rows.keys()) ids.add(id);

  const actionNames: string[] = [];
  const environment: string[] = [];
  const others = (table: string) => tables.filter((other) => other !== table).map(tableVar);
  for (const table of [...context.readTables].sort()) {
    const variable = tableVar(table);
    const name = `Delete_${table}`;
    environment.push(`${name} ==\n  \\E i \\in DOMAIN ${variable} :\n    /\\ ${variable}' = [j \\in DOMAIN ${variable} \\ {i} |-> ${variable}[j]]\n    /\\ UNCHANGED <<${[...others(table), 'last'].join(', ')}>>`);
    actionNames.push(name);
  }
  if (roleMode?.member.kind === 'role') {
    const variable = tableVar(member.table);
    const { field, names } = roleMode.member;
    const action = `SetRole_${member.table}_${field}`;
    environment.push(`${action} ==\n  \\E i \\in DOMAIN ${variable}, r \\in {${names.map(tlaString).join(', ')}} :\n    /\\ ${variable}' = [${variable} EXCEPT ![i].${field} = r]\n    /\\ UNCHANGED <<${[...others(member.table), 'last'].join(', ')}>>`);
    actionNames.push(action);
  }
  for (const field of [...context.readBooleans].sort()) {
    const [table, name] = field.split('.') as [string, string];
    const variable = tableVar(table);
    const action = `Flip_${table}_${name}`;
    environment.push(`${action} ==\n  \\E i \\in DOMAIN ${variable} :\n    /\\ ${variable}' = [${variable} EXCEPT ![i].${name} = ~@]\n    /\\ UNCHANGED <<${[...others(table), 'last'].join(', ')}>>`);
    actionNames.push(action);
  }

  const actions = writes.map((write) => {
    actionNames.push(write.name);
    const table = tableVar(write.table);
    const quantifiers = ['u \\in Users', ...write.params.map((param) => `p_${param} \\in Ids`)].join(', ');
    if (write.owner !== undefined) {
      // 範囲の根の行を作る書き込み。新しい行の持ち主は書いた人でなければならない。
      return [
        `\\* ${write.comment}`,
        `${write.name} ==`,
        `  \\E ${quantifiers} :`,
        `    /\\ ${write.guard}`,
        `    /\\ last' = [component |-> ${tlaString(write.component)}, table |-> ${tlaString(write.table)}, field |-> ${tlaString(write.field)},`,
        `                user |-> u, record |-> "(new)",`,
        ...(roleMode !== null ? [`                role |-> "owner", action |-> "(create)",`] : []),
        `                rule |-> (${write.owner}) = u,`,
        `                member |-> TRUE]`,
        `    /\\ UNCHANGED tables`,
      ].join('\n');
    }
    const byRow = write.rid !== null || write.rids !== undefined;
    const lets = write.rid !== null ? [`rid == ${write.rid}`] : write.rids === undefined ? [`s == ${write.scope}`] : [];
    const conditions = [write.guard];
    const recordCode = byRow ? 'rid' : '"(new)"';
    if (write.rid !== null) {
      conditions.push(`rid \\in DOMAIN ${table}`);
    }
    const scopeOf = byRow ? `Scope_${write.table}(${table}[rid])` : 's';
    const fields = [
      `component |-> ${tlaString(write.component)}, table |-> ${tlaString(write.table)}, field |-> ${tlaString(write.field)}`,
      `user |-> u, record |-> ${recordCode}`,
    ];
    if (roleMode !== null) {
      const action = expectation.writes[`${write.table}.${write.field}`] === undefined ? `Action_${write.table}` : `Action_${write.table}_${safeName(write.field)}`;
      fields.push(`role |-> Role(u, ${scopeOf}), action |-> ${action}`, `rule |-> Roles[Role(u, ${scopeOf})][${action}]`);
    } else {
      fields.push(`rule |-> Rule_${write.table}(u, ${table}[rid])`);
    }
    fields.push(`member |-> InScope(u, ${scopeOf})`);
    if (write.rids !== undefined) {
      // サーバー操作の update と delete。確認が通ったら、書き込む行のどれについても確かめる。
      return [
        `\\* ${write.comment}`,
        `${write.name} ==`,
        `  \\E ${quantifiers} :`,
        `    /\\ ${write.guard}`,
        `    /\\ \\E rid \\in ${write.rids} :`,
        `         /\\ rid \\in DOMAIN ${table}`,
        `         /\\ last' = [${fields.join(',\n                       ')}]`,
        `    /\\ UNCHANGED tables`,
      ].join('\n');
    }
    return [
      `\\* ${write.comment}`,
      `${write.name} ==`,
      `  \\E ${quantifiers} :`,
      `    LET ${lets.join(' ')} IN`,
      ...conditions.map((condition) => `    /\\ ${condition}`),
      `    /\\ last' = [${fields.join(',\n                ')}]`,
      `    /\\ UNCHANGED tables`,
    ].join('\n');
  });

  const sources = roleMode === null
    ? `${expectation.permissions ?? ''} と *.reactive.tsx のサーバー部と setter`
    : `*.reactive.tsx のサーバー部と setter と 'use server' のサーバー操作。import をたどった関数`;
  const only = input.only ?? propertiesOf(expectation);
  for (const property of only) {
    if (!propertiesOf(expectation).includes(property)) throw new UnsupportedError(`この期待では ${property} を確かめない`);
  }
  const properties = [
    `\\* 通った書き込みは期待も許す。`,
    `WritesFollowRule == last = Null \\/ last.rule`,
    `\\* 通った書き込みの書き手はその範囲の持ち主かメンバーである。`,
    `RemovedMemberCannotWrite == last = Null \\/ last.member`,
  ];
  if (roleMode !== null) {
    properties.push(`\\* 持ち主だけができる行いの書き込みは持ち主だけが通す。`, `OwnerOnlyWrites == last = Null \\/ last.action \\notin OwnerOnly \\/ last.role = "owner"`);
    if (decisionChecks.length > 0) {
      properties.push(`\\* domain の関数の判断は今の状態の役割の表と同じ。`, `DomainMatchesTable ==\n  \\A u \\in Users : \\A s \\in DOMAIN ${owners} :\n    ${decisionChecks.join('\n    /\\ ')}`);
    }
  }
  const abstracted = [...new Set(context.abstracted)].map((line) => (line.startsWith(`${srcDir}${path.sep}`) ? line.slice(srcDir.length + 1) : line));
  const tla = [
    `---- MODULE ${moduleName} ----`,
    `\\* atemplate-formal の生成器が書いた。手で直さない。`,
    `\\* 元: ${sources}。`,
    ...(abstracted.length === 0 ? [] : [`\\* 検証の対象外にした文 (入力の検査):`, ...abstracted.map((line) => `\\*   ${line}`)]),
    `EXTENDS Integers, FiniteSets, TLC`,
    ``,
    `CONSTANT Null${context.usesThrown ? ', Thrown' : ''}`,
    ...(context.usesThrown ? [`\\* Thrown: 純粋関数が throw したことを表す値`] : []),
    ``,
    `Users == {${[...users].sort().map(tlaString).join(', ')}}`,
    `\\* props に入りうる id: seed のすべての行の id`,
    `Ids == {${[...ids].sort().map(tlaString).join(', ')}}`,
    ``,
    ...tables.map((table) => `Seed_${table} == ${seedDefinition(database, table)}`),
    ``,
    `VARIABLES ${[...tables.map(tableVar), 'last'].join(', ')}`,
    `tables == <<${tables.map(tableVar).join(', ')}>>`,
    `vars == <<${[...tables.map(tableVar), 'last'].join(', ')}>>`,
    ``,
    `Get(T, i) == IF i \\in DOMAIN T THEN T[i] ELSE Null`,
    `First(S) == IF S = {} THEN Null ELSE CHOOSE x \\in S : TRUE`,
    `Deny == [ok |-> FALSE, val |-> Null]`,
    `Allow(v) == [ok |-> TRUE, val |-> v]`,
    ``,
    `\\* 権限の関数 (H_ は async で [ok, val] を返す。F_ は純粋関数で値を返す)`,
    ...[...new Set(context.translated.values())].flatMap((fn) => [fn.definition, '']),
    `\\* 書き込みの前のサーバー部と権限の確認`,
    ...guards.flatMap((guard) => [guard, '']),
    `\\* 期待 (expect.json)`,
    ...rules,
    `InScope(u, s) ==`,
    `  \\/ (Get(${owners}, s) # Null /\\ Get(${owners}, s).${owner.user} = u)`,
    `  \\/ \\E m \\in DOMAIN ${members} : ${members}[m].${member.user} = u /\\ ${members}[m].${member.scope} = s`,
    ``,
    ...roleDefinitions,
    ...decisionDefinitions,
    `Init ==`,
    ...tables.map((table) => `  /\\ ${tableVar(table)} = Seed_${table}`),
    `  /\\ last = Null`,
    ``,
    ...environment.flatMap((action) => [action, '']),
    ...actions.flatMap((action) => [action, '']),
    `Next ==`,
    ...actionNames.map((name) => `  \\/ ${name}`),
    ``,
    `Spec == Init /\\ [][Next]_vars`,
    ``,
    ...properties,
    `====`,
    ``,
  ].join('\n');
  const cfg = [
    `\\* atemplate-formal の生成器が書いた。`,
    `SPECIFICATION Spec`,
    `CONSTANT Null = Null`,
    ...(context.usesThrown ? ['CONSTANT Thrown = Thrown'] : []),
    ...only.map((property) => `INVARIANT ${property}`),
    ``,
  ].join('\n');
  return { tla, cfg, covered, users: [...users].sort(), abstracted };
}

export function readExpectation(file: string): AppExpectation {
  return JSON.parse(readFileSync(file, 'utf8')) as AppExpectation;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      src: { type: 'string' },
      expect: { type: 'string' },
      out: { type: 'string' },
    },
  });
  if (values.src === undefined || values.expect === undefined) {
    console.error('使い方: node formal/src/app-model/generate.ts --src <アプリの src> --expect <expect.json> [--out <dir>]');
    return 2;
  }
  try {
    const model = generateAppModel({ srcDir: path.resolve(values.src), expectation: readExpectation(values.expect) });
    const out = path.resolve(values.out ?? '.');
    mkdirSync(out, { recursive: true });
    writeFileSync(path.join(out, 'AppPermissions.tla'), model.tla);
    writeFileSync(path.join(out, 'AppPermissions.cfg'), model.cfg);
    for (const write of model.covered) {
      console.log(`${write.file}:${write.line} ${write.component} ${write.table}.${write.field} (${write.via}) <- ${write.guards.join(', ') || 'ヘルパー無し'}`);
    }
    for (const line of model.abstracted) console.log(`対象外: ${line}`);
    console.log(`書いた: ${path.join(out, 'AppPermissions.tla')}`);
    return 0;
  } catch (error) {
    if (error instanceof UnsupportedError) {
      console.error(`生成できない: ${error.message}`);
      return 1;
    }
    throw error;
  }
}

if (import.meta.main) process.exitCode = main();
