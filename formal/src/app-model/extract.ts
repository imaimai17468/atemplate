/**
 * アプリのソースからモデルに要るものを読む。
 * - db.ts: 表とフィールドの型と seed の行 (モデルの最初の状態)
 * - 関数: コンポーネントや関数のファイルから import をたどって見える関数宣言
 *   (権限ヘルパー、事実を読む関数、domain の純粋関数)
 * - *.reactive.tsx: サーバー部 (最初の useReactiveState かフックの呼び出しの前まで) と使われる setter
 * - カスタムフック: FieldRef の引数を setter 付きで束ねるもの
 * - 'use server' のファイル: export された async 関数 (サーバー操作) の権限の確認と書き込み
 * アプリのソースを読むのはこのモジュールだけにする。別の読み方はここに並べて足し、
 * generate.ts は読んだ結果だけを使う。
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

import { type FunctionDecl, promiseAllArgument, type Schema, unsupported, UnsupportedError } from './translate.ts';

export type Seed = ReadonlyMap<string, ReadonlyMap<string, Readonly<Record<string, string | boolean | number>>>>;

export interface Database {
  readonly schema: Schema;
  readonly seed: Seed;
}

export interface FieldWrite {
  readonly table: string;
  /** レコードの id を出す式 (サーバー部の中の名前で書く)。 */
  readonly id: ts.Expression;
  /** ref 経由なら ref の名前。 */
  readonly ref: string | null;
  readonly field: string;
  readonly line: number;
  /** 書き込みの経路: setter の名前かフックの名前。 */
  readonly via: string;
}

export interface Component {
  readonly file: string;
  readonly name: string;
  readonly props: readonly string[];
  readonly serverPart: readonly ts.Statement[];
  readonly writes: readonly FieldWrite[];
  readonly source: ts.SourceFile;
}

export function parse(file: string, text = readFileSync(file, 'utf8')): ts.SourceFile {
  return ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
}

function literalValue(node: ts.Expression): string | boolean | number {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (node.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll('_', ''));
  return unsupported(node, 'seed の値は文字列か真偽値か数で書く');
}

function propertyName(node: ts.PropertyName): string {
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return unsupported(node, '名前を読めない');
}

/** db.ts の database({...}, { seed }) を読む。 */
export function readDatabase(file: string, text?: string): Database {
  const source = parse(file, text);
  let call: ts.CallExpression | undefined;
  const visit = (node: ts.Node): void => {
    if (call === undefined && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'database') call = node;
    else ts.forEachChild(node, visit);
  };
  visit(source);
  if (call === undefined) throw new UnsupportedError(`${file}: database(...) が無い`);
  const [tablesArg, optionsArg] = call.arguments;
  if (tablesArg === undefined || !ts.isObjectLiteralExpression(tablesArg)) unsupported(call, 'database の最初の引数はオブジェクトで書く');
  const tables = new Map<string, Map<string, 'text' | 'boolean' | 'integer'>>();
  for (const property of tablesArg.properties) {
    if (!ts.isPropertyAssignment(property)) unsupported(property, '表の宣言');
    const table = property.initializer;
    if (!ts.isCallExpression(table) || !ts.isIdentifier(table.expression) || table.expression.text !== 'table') unsupported(property, 'table(...) で宣言する');
    const fieldsArg = table.arguments[0];
    if (fieldsArg === undefined || !ts.isObjectLiteralExpression(fieldsArg)) unsupported(table, 'フィールドはオブジェクトで書く');
    const fields = new Map<string, 'text' | 'boolean' | 'integer'>();
    for (const field of fieldsArg.properties) {
      if (!ts.isPropertyAssignment(field) || !ts.isCallExpression(field.initializer) || !ts.isIdentifier(field.initializer.expression)) unsupported(field, 'フィールドの宣言');
      const kind = field.initializer.expression.text;
      if (kind !== 'text' && kind !== 'boolean' && kind !== 'integer') unsupported(field, '知らないフィールドの型');
      fields.set(propertyName(field.name), kind);
    }
    tables.set(propertyName(property.name), fields);
  }
  const seed = new Map<string, Map<string, Record<string, string | boolean | number>>>();
  for (const name of tables.keys()) seed.set(name, new Map());
  if (optionsArg !== undefined && ts.isObjectLiteralExpression(optionsArg)) {
    for (const option of optionsArg.properties) {
      if (!ts.isPropertyAssignment(option) || propertyName(option.name) !== 'seed') continue;
      if (!ts.isObjectLiteralExpression(option.initializer)) unsupported(option, 'seed はオブジェクトで書く');
      for (const tableSeed of option.initializer.properties) {
        if (!ts.isPropertyAssignment(tableSeed) || !ts.isObjectLiteralExpression(tableSeed.initializer)) unsupported(tableSeed, 'seed の表');
        const rows = seed.get(propertyName(tableSeed.name));
        if (rows === undefined) unsupported(tableSeed, 'seed に宣言の無い表');
        for (const row of tableSeed.initializer.properties) {
          if (!ts.isPropertyAssignment(row) || !ts.isObjectLiteralExpression(row.initializer)) unsupported(row, 'seed の行');
          const record: Record<string, string | boolean | number> = {};
          for (const cell of row.initializer.properties) {
            if (!ts.isPropertyAssignment(cell)) unsupported(cell, 'seed のセル');
            record[propertyName(cell.name)] = literalValue(cell.initializer);
          }
          rows.set(propertyName(row.name), record);
        }
      }
    }
  }
  return { schema: { tables }, seed };
}

function functionParams(fn: ts.FunctionLikeDeclaration): string[] {
  return fn.parameters.map((param) => {
    if (!ts.isIdentifier(param.name)) unsupported(param, '関数の引数は名前で受ける (分割代入は訳さない)');
    if (param.initializer !== undefined || param.dotDotDotToken !== undefined || param.questionToken !== undefined) unsupported(param, '既定値と省略と残りの引数は訳さない');
    return param.name.text;
  });
}

const isAsync = (node: ts.FunctionDeclaration): boolean => node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword) ?? false;

/**
 * ファイルから見える関数の索引。ファイルの最上位の関数宣言と名前付きの import (src の中のファイルだけ) を見る。
 * overrides でファイルの中身を差し替えられる (壊した版のため)。
 */
export class FunctionIndex {
  readonly #srcDir: string;
  readonly #overrides: ReadonlyMap<string, string>;
  readonly #sources = new Map<string, ts.SourceFile>();
  readonly #visible = new Map<string, Map<string, FunctionDecl | ts.Node>>();
  readonly #aliases = new Map<string, string>();

  constructor(srcDir: string, overrides: ReadonlyMap<string, string> = new Map()) {
    this.#srcDir = srcDir;
    this.#overrides = overrides;
  }

  source(file: string): ts.SourceFile {
    let source = this.#sources.get(file);
    if (source === undefined) {
      source = parse(file, this.#overrides.get(file));
      this.#sources.set(file, source);
    }
    return source;
  }

  /** file の名前で見えるものを別のファイル (例: 期待の表の式) からも見えるようにする。 */
  alias(name: string, file: string): void {
    this.#aliases.set(name, file);
  }

  /** ファイルの最上位の宣言。関数でない値は node のまま (呼ばれたら断るため)。 */
  #own(file: string): Map<string, FunctionDecl | ts.Node> {
    const own = new Map<string, FunctionDecl | ts.Node>();
    const source = this.source(file);
    for (const statement of source.statements) {
      if (ts.isFunctionDeclaration(statement) && statement.name !== undefined && statement.body !== undefined) {
        own.set(statement.name.text, {
          name: statement.name.text,
          key: `${path.relative(this.#srcDir, file)}#${statement.name.text}`,
          // 引数は呼ばれたときに確かめる。呼ばれない関数 (コンポーネントなど) の形では止めない。
          get params() { return functionParams(statement); },
          body: statement.body.statements,
          async: isAsync(statement),
          node: statement,
        });
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) own.set(declaration.name.text, declaration);
        }
      }
    }
    return own;
  }

  #names(file: string): Map<string, FunctionDecl | ts.Node> {
    const done = this.#visible.get(file);
    if (done !== undefined) return done;
    const names = this.#own(file);
    this.#visible.set(file, names);
    for (const statement of this.source(file).statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier) || statement.importClause?.isTypeOnly === true) continue;
      const named = statement.importClause?.namedBindings;
      if (named === undefined || !ts.isNamedImports(named)) continue;
      const target = resolveImport(this.#srcDir, file, statement.moduleSpecifier.text);
      if (target === null) continue;
      const exported = this.#own(target);
      for (const element of named.elements) {
        if (element.isTypeOnly) continue;
        const found = exported.get((element.propertyName ?? element.name).text);
        if (found !== undefined) names.set(element.name.text, found);
      }
    }
    return names;
  }

  #find(node: ts.Node, name: string): FunctionDecl | ts.Node | undefined {
    const fileName = node.getSourceFile().fileName;
    return this.#names(this.#aliases.get(fileName) ?? fileName).get(name);
  }

  /** node のあるファイルで name が指す関数。関数宣言でない値なら断る。見えなければ undefined。 */
  lookup(node: ts.Node, name: string): FunctionDecl | undefined {
    const found = this.#find(node, name);
    if (found === undefined) return undefined;
    if ('key' in found) return found;
    return unsupported(node, `${name} は関数宣言ではない (アロー関数や値は訳さない)`);
  }

  /** node のあるファイルで name が指す最上位の const の初期値。const でなければ undefined。 */
  constant(node: ts.Node, name: string): ts.Expression | undefined {
    const found = this.#find(node, name);
    if (found === undefined || 'key' in found || !ts.isVariableDeclaration(found) || found.initializer === undefined) return undefined;
    return (ts.getCombinedNodeFlags(found) & ts.NodeFlags.Const) === 0 ? undefined : found.initializer;
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry.startsWith('.')) continue;
    const file = path.join(dir, entry);
    if (statSync(file).isDirectory()) walk(file, out);
    else out.push(file);
  }
  return out;
}

export function reactiveComponents(srcDir: string): string[] {
  return walk(srcDir).filter((file) => file.endsWith('.reactive.tsx')).sort();
}

function containsCall(node: ts.Node, test: (name: string) => boolean): boolean {
  let found = false;
  const visit = (child: ts.Node): void => {
    if (found) return;
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression) && test(child.expression.text)) found = true;
    else ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

const isHook = (name: string): boolean => /^use[A-Z]/.test(name);

/** 名前が宣言以外で使われる回数。 */
function uses(root: ts.Node, name: string, declaration: ts.Node): number {
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && node.text === name && node !== declaration) count += 1;
    ts.forEachChild(node, visit);
  };
  visit(root);
  return count;
}

/** ref.f か db.T.ref(id).f を表と id とフィールドに分ける。 */
function fieldRef(node: ts.Expression, refs: ReadonlyMap<string, string>): { table: string; id: ts.Expression | null; ref: string | null; field: string } | null {
  if (!ts.isPropertyAccessExpression(node)) return null;
  const field = node.name.text;
  const target = node.expression;
  if (ts.isIdentifier(target) && refs.has(target.text)) return { table: refs.get(target.text) as string, id: null, ref: target.text, field };
  if (ts.isCallExpression(target) && ts.isPropertyAccessExpression(target.expression) && target.expression.name.text === 'ref') {
    const db = target.expression.expression;
    if (ts.isPropertyAccessExpression(db) && ts.isIdentifier(db.expression) && db.expression.text === 'db') {
      const [id] = target.arguments;
      if (id !== undefined) return { table: db.name.text, id, ref: null, field };
    }
  }
  return null;
}

/** フックのどの引数が setter 付きで束ねられるか。 */
export function hookWrites(file: string, name: string): number[] {
  const source = parse(file);
  const written: number[] = [];
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || statement.name?.text !== name || statement.body === undefined) continue;
    const params = statement.parameters.map((param) => (ts.isIdentifier(param.name) ? param.name.text : ''));
    const visit = (node: ts.Node): void => {
      if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer !== undefined && ts.isCallExpression(node.initializer)
        && ts.isIdentifier(node.initializer.expression) && node.initializer.expression.text === 'useReactiveState') {
        const [arg] = node.initializer.arguments;
        const setter = node.name.elements[1];
        if (arg !== undefined && ts.isIdentifier(arg) && setter !== undefined && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) {
          const index = params.indexOf(arg.text);
          if (index !== -1 && uses(statement.body as ts.Block, setter.name.text, setter.name) > 0) written.push(index);
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(statement.body);
  }
  return written;
}

/** import の指定をファイルに解く。@/ は src を指す。 */
function resolveImport(srcDir: string, from: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('@/')) base = path.join(srcDir, specifier.slice(2));
  else if (specifier.startsWith('.')) base = path.resolve(path.dirname(from), specifier);
  else return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
  }
  return null;
}

export function readComponent(srcDir: string, file: string, source: ts.SourceFile = parse(file)): Component | null {
  const fn = source.statements.find((statement): statement is ts.FunctionDeclaration =>
    ts.isFunctionDeclaration(statement) && (statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword) ?? false));
  if (fn === undefined || fn.body === undefined) return null;
  const imports = new Map<string, string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const named = statement.importClause?.namedBindings;
    if (named !== undefined && ts.isNamedImports(named)) {
      for (const element of named.elements) imports.set(element.name.text, statement.moduleSpecifier.text);
    }
  }
  const props: string[] = [];
  const [first] = fn.parameters;
  if (first !== undefined && ts.isObjectBindingPattern(first.name)) {
    for (const element of first.name.elements) {
      if (ts.isIdentifier(element.name)) props.push(element.name.text);
    }
  }
  const statements = fn.body.statements;
  const end = statements.findIndex((statement) => ts.isReturnStatement(statement) || containsCall(statement, isHook));
  const serverPart = end === -1 ? statements : statements.slice(0, end);
  const refs = new Map<string, string>();
  for (const statement of serverPart) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer !== undefined && ts.isCallExpression(declaration.initializer)) {
        const callee = declaration.initializer.expression;
        if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'ref' && ts.isPropertyAccessExpression(callee.expression)
          && ts.isIdentifier(callee.expression.expression) && callee.expression.expression.text === 'db') {
          refs.set(declaration.name.text, callee.expression.name.text);
        }
      }
    }
  }
  const writes: FieldWrite[] = [];
  const line = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  const visit = (node: ts.Node): void => {
    if (ts.isVariableDeclaration(node) && node.initializer !== undefined && ts.isCallExpression(node.initializer) && ts.isIdentifier(node.initializer.expression)) {
      const callee = node.initializer.expression.text;
      if (callee === 'useReactiveState' && ts.isArrayBindingPattern(node.name)) {
        const [arg] = node.initializer.arguments;
        const setter = node.name.elements[1];
        const target = arg === undefined ? null : fieldRef(arg, refs);
        if (target !== null && setter !== undefined && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)
          && uses(fn.body as ts.Block, setter.name.text, setter.name) > 0) {
          writes.push({ table: target.table, id: target.id ?? (arg as ts.Expression), ref: target.ref, field: target.field, line: line(node), via: setter.name.text });
        }
      } else if (isHook(callee) && callee !== 'useReactiveState') {
        const specifier = imports.get(callee);
        const hookFile = specifier === undefined ? null : resolveImport(srcDir, file, specifier);
        if (hookFile !== null) {
          for (const index of hookWrites(hookFile, callee)) {
            const arg = node.initializer.arguments[index];
            const target = arg === undefined ? null : fieldRef(arg, refs);
            if (target !== null) writes.push({ table: target.table, id: target.id ?? (arg as ts.Expression), ref: target.ref, field: target.field, line: line(node), via: callee });
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(fn.body);
  return { file, name: fn.name?.text ?? path.basename(file), props, serverPart, writes, source };
}

/** サーバー操作の 1 つの書き込み。 */
export interface OperationWrite {
  readonly line: number;
  /** この書き込みより前の、書き込みでない文 (権限の確認)。 */
  readonly guard: readonly ts.Statement[];
  readonly table: string;
  readonly method: 'insert' | 'update' | 'delete';
  /** update と delete の行の id。 */
  readonly id: ts.Expression | null;
  /** insert の値。update の値は権限に関わらないので読まない。 */
  readonly values: ts.ObjectLiteralExpression | null;
  /** for (const <name> of <rows>) か <rows>.map((<name>) => ...) の中の書き込みなら、その名前と行の式。 */
  readonly loop: { readonly name: string; readonly rows: ts.Expression; readonly via: 'for' | 'map' } | null;
}

/** サーバー操作: 'use server' のファイルの export された async 関数。 */
export interface Operation {
  readonly file: string;
  readonly name: string;
  readonly params: readonly string[];
  readonly writes: readonly OperationWrite[];
}

const isUseServer = (source: ts.SourceFile): boolean => {
  const [first] = source.statements;
  return first !== undefined && ts.isExpressionStatement(first) && ts.isStringLiteral(first.expression) && first.expression.text === 'use server';
};

function awaitedCall(statement: ts.Statement): ts.CallExpression | null {
  if (!ts.isExpressionStatement(statement) || !ts.isAwaitExpression(statement.expression)) return null;
  const call = statement.expression.expression;
  return ts.isCallExpression(call) ? call : null;
}

/** db.transaction(...) か。 */
function isTransaction(call: ts.CallExpression): boolean {
  const callee = call.expression;
  return ts.isPropertyAccessExpression(callee) && callee.name.text === 'transaction' && ts.isIdentifier(callee.expression) && callee.expression.text === 'db';
}

const WRITE_METHODS = ['insert', 'update', 'delete'] as const;

/** db.<table>.insert/update/delete(...) を表とメソッドに分ける。 */
function dbWrite(call: ts.CallExpression): { table: string; method: OperationWrite['method'] } | null {
  const callee = call.expression;
  if (!ts.isPropertyAccessExpression(callee) || !ts.isPropertyAccessExpression(callee.expression)) return null;
  const db = callee.expression.expression;
  if (!ts.isIdentifier(db) || db.text !== 'db') return null;
  const method = WRITE_METHODS.find((each) => each === callee.name.text);
  return method === undefined ? null : { table: callee.expression.name.text, method };
}

type WriteCall = { call: ts.CallExpression; table: string; method: OperationWrite['method'] };

/** await db.<表>.insert/update/delete(...) の文なら呼び出しと表とメソッド。 */
function writeStatement(statement: ts.Statement): WriteCall | null {
  const call = awaitedCall(statement);
  const write = call === null ? null : dbWrite(call);
  return call === null || write === null ? null : { call, ...write };
}

/** db.<表>.<書き込み>(...) (await は有っても無くてもよい) なら呼び出しと表とメソッド。 */
function writeExpression(node: ts.Expression): WriteCall | null {
  let expression = node;
  while (ts.isParenthesizedExpression(expression) || ts.isAwaitExpression(expression)) expression = expression.expression;
  const write = ts.isCallExpression(expression) ? dbWrite(expression) : null;
  return write === null ? null : { call: expression as ts.CallExpression, ...write };
}

/** 1 つの書き込み。loop は行ごとの書き込みのときの名前と行。 */
interface FoundWrite {
  readonly write: WriteCall;
  readonly loop: OperationWrite['loop'];
}

/** for (const x of rows) { await db.<表>.<書き込み>(...) } なら名前と行の式と中の書き込み。 */
function loopWrite(statement: ts.Statement): FoundWrite | null {
  if (!ts.isForOfStatement(statement) || statement.awaitModifier !== undefined || !ts.isVariableDeclarationList(statement.initializer)) return null;
  const [declaration] = statement.initializer.declarations;
  if (statement.initializer.declarations.length !== 1 || declaration === undefined || !ts.isIdentifier(declaration.name)) return null;
  const body = ts.isBlock(statement.statement) ? statement.statement.statements : [statement.statement];
  const [only] = body;
  const write = body.length === 1 && only !== undefined ? writeStatement(only) : null;
  return write === null ? null : { write, loop: { name: declaration.name.text, rows: statement.expression, via: 'for' } };
}

/**
 * rows.map((x) => db.<表>.<書き込み>(...)) なら名前と行の式と中の書き込み。
 * 関数は (x) => 書き込み、async (x) => await 書き込み、{ return 書き込み; }、{ await 書き込み; } のどれか。
 */
function mapWrite(node: ts.Expression): FoundWrite | null {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression) || node.expression.name.text !== 'map') return null;
  const [fn] = node.arguments;
  if (node.arguments.length !== 1 || fn === undefined || !(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))) return null;
  const [param] = fn.parameters;
  if (fn.parameters.length !== 1 || param === undefined || !ts.isIdentifier(param.name)) return null;
  let write: WriteCall | null = null;
  if (!ts.isBlock(fn.body)) write = writeExpression(fn.body);
  else if (fn.body.statements.length === 1) {
    const [only] = fn.body.statements;
    if (only !== undefined && ts.isReturnStatement(only) && only.expression !== undefined) write = writeExpression(only.expression);
    else if (only !== undefined) write = writeStatement(only);
  }
  return write === null ? null : { write, loop: { name: param.name.text, rows: node.expression.expression, via: 'map' } };
}

/**
 * await Promise.all(...) の中の書き込み。Promise.all でなければ null。
 * 引数は rows.map(...) か、要素が書き込みか rows.map(...) の配列の literal。
 * 書き込みは並んで動くが、モデルの書き込みは 1 つずつ確かめるので、順に書くのと同じに訳す。
 * 書き込みでないものを混ぜていれば断る (どれが権限の確認でどれが書き込みかを分けられない)。
 */
function parallelWrites(statement: ts.Statement): FoundWrite[] | null {
  if (!ts.isExpressionStatement(statement)) return null;
  const arg = promiseAllArgument(statement.expression);
  if (arg === null) return null;
  const items = ts.isArrayLiteralExpression(arg) ? [...arg.elements] : [arg];
  const found = items.map((item) => (ts.isSpreadElement(item) ? null : mapWrite(item) ?? (() => {
    const write = writeExpression(item);
    return write === null ? null : { write, loop: null };
  })()));
  if (found.every((each) => each === null)) return null;
  const other = items.find((_, position) => found[position] === null);
  if (other !== undefined) unsupported(other, `Promise.all の中に書き込みと書き込みでないものを混ぜない。${WRITE_SHAPES}`);
  return found as FoundWrite[];
}

/** 文の中の書き込み。書き込みの文でなければ null。 */
function writesOf(statement: ts.Statement): FoundWrite[] | null {
  const loop = loopWrite(statement);
  if (loop !== null) return [loop];
  const write = writeStatement(statement);
  if (write !== null) return [{ write, loop: null }];
  return parallelWrites(statement);
}

const WRITE_SHAPES = '書き込みは await db.<表>.insert/update/delete(...) の文、for (const x of 行) { await db.<表>.update/delete(x.id ...) }、await Promise.all(行.map((x) => db.<表>.update/delete(x.id ...)))、await Promise.all([db.<表>.<書き込み>(...), ...]) のどれかで書く (for と map の中は 1 つの書き込みだけ。await の無い map や forEach の中の書き込みは訳さない)';

/**
 * 'use server' のファイルからサーバー操作を読む。'use server' で始まらなければ空。
 * 本体は「権限の確認の文と書き込みの文。最後の文は書き込み」の形だけを読む。
 * 書き込みは本体の文か、本体の 1 文だけの for...of の中か、本体の await Promise.all(...) の中に置く (WRITE_SHAPES)。それより前の書き込みでない文をその書き込みの権限の確認とする。
 * await db.transaction(async () => { ... }) の 1 文で包んであればその中を読む。ほかの形は断る。
 */
export function readOperations(file: string, source: ts.SourceFile = parse(file)): Operation[] {
  if (!isUseServer(source)) return [];
  const operations: Operation[] = [];
  const line = (node: ts.Node): number => source.getLineAndCharacterOfPosition(node.getStart()).line + 1;
  for (const statement of source.statements) {
    if (!ts.isFunctionDeclaration(statement) || statement.name === undefined || statement.body === undefined) continue;
    if (!(statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false)) continue;
    if (!isAsync(statement)) unsupported(statement, 'サーバー操作は async 関数で書く');
    let body: readonly ts.Statement[] = statement.body.statements;
    const only = body.length === 1 ? awaitedCall(body[0] as ts.Statement) : null;
    if (only !== null && isTransaction(only)) {
      const [callback] = only.arguments;
      if (callback === undefined || !(ts.isArrowFunction(callback) || ts.isFunctionExpression(callback)) || callback.parameters.length > 0 || !ts.isBlock(callback.body)) {
        unsupported(only, 'db.transaction には引数の無い async () => { ... } を渡す');
      }
      body = callback.body.statements;
    }
    const last = body.at(-1);
    if (last === undefined || writesOf(last) === null) {
      unsupported(last ?? statement, `サーバー操作の最後の文は書き込みにする。${WRITE_SHAPES}`);
    }
    const writes: OperationWrite[] = [];
    const guard: ts.Statement[] = [];
    for (const inner of body) {
      const found = writesOf(inner);
      if (found === null) {
        let nested: ts.Node | null = null;
        const visit = (node: ts.Node): void => {
          if (nested === null && ts.isCallExpression(node) && (dbWrite(node) !== null || isTransaction(node))) nested = node;
          else ts.forEachChild(node, visit);
        };
        visit(inner);
        if (nested !== null) unsupported(nested, WRITE_SHAPES);
        guard.push(inner);
        continue;
      }
      // Promise.all の中の書き込みは要素ごとの行に置く。
      const parallel = ts.isExpressionStatement(inner) && promiseAllArgument(inner.expression) !== null;
      for (const { write, loop } of found) {
        const { call, table, method } = write;
        const [first, second] = call.arguments;
        let id: ts.Expression | null = null;
        let values: ts.Expression | null = null;
        if (method === 'insert') {
          values = first ?? null;
          if (values === null || !ts.isObjectLiteralExpression(values)) unsupported(values ?? call, 'insert の値はオブジェクトの literal で書く (範囲のフィールドを読むため)');
          if (loop !== null) unsupported(call, `${loop.via} の中の insert は訳さない (行ごとに範囲を読めない)`);
        } else {
          id = first ?? null;
          if (id === null) unsupported(call, `${method} に id が無い`);
          if (method === 'update' && second === undefined) unsupported(call, '書き込む値が無い');
        }
        writes.push({
          line: line(parallel ? call : inner),
          guard: [...guard],
          table,
          method,
          id,
          values: values as ts.ObjectLiteralExpression | null,
          loop,
        });
      }
    }
    operations.push({ file, name: statement.name.text, params: functionParams(statement), writes });
  }
  return operations;
}

/** src の下のすべての .ts と .tsx (テストを除く)。 */
export function sourceFiles(srcDir: string): string[] {
  return walk(srcDir).filter((file) => /\.tsx?$/.test(file) && !/\.(test|spec)\.tsx?$/.test(file) && !file.endsWith('.d.ts')).sort();
}
