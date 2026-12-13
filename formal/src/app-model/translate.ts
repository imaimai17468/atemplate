/**
 * 権限の関数とサーバー部の TypeScript を TLA+ の式に訳す。
 * 訳せるのは権限チェックによく出る小さな部分だけ。知らない形に出会ったら場所と形の名前を添えて止まる。
 * 推測では訳さない。推測で訳すとコードと違うモデルが通ってしまう。
 *
 * 権限の判定に使わない値は訳さなくてよい。訳せない式で作った const の値は「訳さない値」(opaque) として持ち、
 * 権限の判定 (forbidden() の条件、return、権限の関数の引数、書き込む行や範囲) に使われたときにだけ止まる。
 * forbidden() でない throw (入力の検査) の条件は、訳せる部分だけを Deny にし、訳せない部分は検証の対象外にする。
 * 対象外にすると書き込みが通る道が増えるだけなので、権限の誤りを見落とすことはない。対象外にした文は abstracted に残す。
 *
 * 関数は 2 種類ある。
 * - async 関数 (権限ヘルパーと事実を読む関数): forbidden() で断る。[ok, val] を返す演算子 H_ になる。
 * - async でない関数 (domain の純粋関数): 値を返す演算子 F_ になる。
 * どちらも呼ぶ側の引数の型ごとに 1 つの演算子を作る。
 */
import ts from 'typescript';

export class UnsupportedError extends Error {}

export type Type =
  | { readonly kind: 'bool' }
  | { readonly kind: 'value' }
  | { readonly kind: 'null' }
  | { readonly kind: 'user' }
  | { readonly kind: 'row'; readonly table: string }
  | { readonly kind: 'rows'; readonly table: string }
  | { readonly kind: 'record'; readonly fields: ReadonlyMap<string, Type> }
  /** 配列の literal。TLA+ の列 <<...>> にする。 */
  | { readonly kind: 'list'; readonly element: Type }
  /** 訳せない式で作った値。権限の判定に使われたら reason を添えて止まる。 */
  | { readonly kind: 'opaque'; readonly reason: string };

export interface Typed {
  readonly code: string;
  readonly type: Type;
}

export const BOOL: Type = { kind: 'bool' };
export const VALUE: Type = { kind: 'value' };
export const NULL: Type = { kind: 'null' };
export const USER: Type = { kind: 'user' };

export interface Schema {
  /** 表の名前 -> フィールドの名前 -> text / boolean / integer */
  readonly tables: ReadonlyMap<string, ReadonlyMap<string, 'text' | 'boolean' | 'integer'>>;
}

/** ソースの関数宣言。 */
export interface FunctionDecl {
  readonly name: string;
  /** src からのパスと名前 (例: domain/authz.ts#projectAccess)。 */
  readonly key: string;
  readonly params: readonly string[];
  readonly body: readonly ts.Statement[];
  readonly async: boolean;
  readonly node: ts.FunctionDeclaration;
}

/** 訳した関数: TLA+ の演算子の定義。 */
export interface TranslatedFunction {
  readonly op: string;
  /** 元の関数の key。 */
  readonly key: string;
  /** 本体の式。 */
  readonly body: string;
  readonly definition: string;
  /** async 関数なら成功したときの val の型。純粋関数なら返す値の型。 */
  readonly returns: Type;
  readonly async: boolean;
  /** 中で requireUser() を呼ぶ。呼ぶ側の利用者を最初の引数で渡す。 */
  readonly actor: boolean;
}

export interface Context {
  readonly schema: Schema;
  /** node のあるファイルから name で見える関数。無ければ undefined。 */
  readonly lookup: (node: ts.Node, name: string) => FunctionDecl | undefined;
  /** node のあるファイルから name で見える最上位の const の初期値。無ければ undefined。 */
  readonly constant: (node: ts.Node, name: string) => ts.Expression | undefined;
  /** 関数の key と引数の型 -> 訳した演算子。定義は呼ばれる側が先に入る。 */
  readonly translated: Map<string, TranslatedFunction>;
  /** 訳している途中の関数 (再帰を断るため)。 */
  readonly inProgress: Set<string>;
  /** 演算子の名前 -> 関数の key と引数の型。 */
  readonly operators: Map<string, string>;
  /** user.id と比べられた表のフィールド (例: projects.ownerId)。利用者の集合を作るのに使う。 */
  readonly userFields: Set<string>;
  /** サーバー部が読んだ表。 */
  readonly readTables: Set<string>;
  /** 条件の中で読んだ真偽値のフィールド。モデルはこれを切り替える。 */
  readonly readBooleans: Set<string>;
  /** 検証の対象外にした文 (場所とコードの頭)。 */
  readonly abstracted: string[];
  /** 一意な名前を作る。 */
  counter: { value: number };
}

export function newContext(schema: Schema, lookup: Context['lookup'], constant: Context['constant'] = () => undefined): Context {
  return {
    schema,
    lookup,
    constant,
    abstracted: [],
    translated: new Map(),
    inProgress: new Set(),
    operators: new Map(),
    userFields: new Set(),
    readTables: new Set(),
    readBooleans: new Set(),
    counter: { value: 0 },
  };
}

export interface Scope {
  readonly vars: Map<string, Typed>;
  /** db.<table>.ref(<id>) を持つ名前。 */
  readonly refs: Map<string, { readonly table: string; readonly id: Typed }>;
  /** requireUser() が返す利用者の式。 */
  readonly actingUser: string;
  /** requireUser() を使った。関数の中なら呼ぶ側から利用者を受け取る。 */
  readonly actorUsed?: { value: boolean };
}

export function where(node: ts.Node): string {
  const file = node.getSourceFile();
  const { line, character } = file.getLineAndCharacterOfPosition(node.getStart());
  return `${file.fileName}:${line + 1}:${character + 1}`;
}

/** 訳せない形で止まる。メッセージには場所と形の名前 (TypeScript の SyntaxKind) とコードの頭を入れる。 */
export function unsupported(node: ts.Node, what: string): never {
  throw new UnsupportedError(`${where(node)}: ${what} [${ts.SyntaxKind[node.kind]}]: ${node.getText().slice(0, 120)}`);
}

/** 権限の判定に使える式の一覧。訳せない値を権限の判定に使ったときのメッセージに添える。 */
const TRANSLATABLE = '名前、文字列と数と真偽値と null、a.b と a?.b、=== !== && || ! ?? と三項演算子、配列の literal と find/some/includes、純粋関数の呼び出し、await db.<表>.get/findMany';

/** 訳さない値。読まれたら止まる。 */
function opaque(error: UnsupportedError): Typed {
  return { code: 'Null', type: { kind: 'opaque', reason: error.message } };
}

function unwrap(node: ts.Expression): ts.Expression {
  let current = node;
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isNonNullExpression(current) || ts.isSatisfiesExpression(current)) {
    current = current.expression;
  }
  return current;
}

/** TLA+ の文字列。TLA+ は ASCII しか読まない。ほかの文字は ~XXXX (UTF-16 の 16 進) に置き換える。 */
export function tlaString(value: string): string {
  return JSON.stringify(value).replace(/[^\x20-\x7e]/g, (char) => `~${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function tableVar(table: string): string {
  return `t_${table}`;
}

/** 型を比べるための文字列。 */
export function typeKey(type: Type): string {
  switch (type.kind) {
    case 'row':
    case 'rows':
      return `${type.kind}:${type.table}`;
    case 'record':
      return `{${[...type.fields].sort(([a], [b]) => a.localeCompare(b)).map(([name, field]) => `${name}:${typeKey(field)}`).join(',')}}`;
    case 'list':
      return `list:${typeKey(type.element)}`;
    default:
      return type.kind;
  }
}

/** 2 つの枝の型を合わせる。null と別の型なら別の型にする (null かもしれない値として扱う)。 */
function joinTypes(a: Type, b: Type, node: ts.Node): Type {
  if (a.kind === 'opaque') return a;
  if (b.kind === 'opaque') return b;
  if (a.kind === 'null') return b;
  if (b.kind === 'null') return a;
  if (typeKey(a) === typeKey(b)) return a;
  if ((a.kind === 'value' && b.kind === 'value')) return a;
  return unsupported(node, `枝ごとに違う型を返す (${typeKey(a)} と ${typeKey(b)})`);
}

/** db.<table> の <table>。違えば null。 */
function dbTable(node: ts.Expression): string | null {
  const expression = unwrap(node);
  if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === 'db') {
    return expression.name.text;
  }
  return null;
}

/** db.<table>.<method>(...) なら [table, method, call]。 */
export function dbCall(node: ts.Expression): { table: string; method: string; call: ts.CallExpression } | null {
  let expression = unwrap(node);
  if (ts.isAwaitExpression(expression)) expression = unwrap(expression.expression);
  if (!ts.isCallExpression(expression) || !ts.isPropertyAccessExpression(expression.expression)) return null;
  const table = dbTable(expression.expression.expression);
  return table === null ? null : { table, method: expression.expression.name.text, call: expression };
}

function fieldType(context: Context, table: string, field: string, node: ts.Node): Type {
  if (field === 'id') return VALUE;
  const fields = context.schema.tables.get(table);
  const kind = fields?.get(field);
  if (kind === undefined) unsupported(node, `${table} に ${field} というフィールドが無い`);
  return kind === 'boolean' ? BOOL : VALUE;
}

export function asBool(value: Typed): string {
  if (value.type.kind === 'bool') return value.code;
  // 値が無いことを偽とみなす。文字列の空や 0 は区別しない (権限チェックでは使わない前提)。
  return `((${value.code}) # Null)`;
}

function isUserId(value: ts.Expression, scope: Scope): boolean {
  const expression = unwrap(value);
  return ts.isPropertyAccessExpression(expression) && expression.name.text === 'id' && ts.isIdentifier(expression.expression) && scope.vars.get(expression.expression.text)?.type.kind === 'user';
}

/** a.b が表の行のフィールドなら "table.field"。 */
function rowField(value: ts.Expression, scope: Scope): string | null {
  const expression = unwrap(value);
  if (!ts.isPropertyAccessExpression(expression) || !ts.isIdentifier(expression.expression)) return null;
  const type = scope.vars.get(expression.expression.text)?.type;
  return type?.kind === 'row' ? `${type.table}.${expression.name.text}` : null;
}

export function translateExpression(node: ts.Expression, scope: Scope, context: Context): Typed {
  const expression = unwrap(node);
  if (ts.isIdentifier(expression)) {
    if (expression.text === 'undefined') return { code: 'Null', type: NULL };
    const found = scope.vars.get(expression.text);
    if (found?.type.kind === 'opaque') {
      throw new UnsupportedError(`${where(expression)}: ${expression.text} を権限の判定に使っているが、この値は訳せない式から作られている。`
        + `権限の判定に使う値は訳せる式 (${TRANSLATABLE}) で作るか、サーバー操作の引数で受け取る。元の式: ${found.type.reason}`);
    }
    if (found !== undefined) return found;
    const initializer = context.constant(expression, expression.text);
    // 最上位の const (例: export const MEMBER_ROLES = [...] as const) はその初期値を訳す。
    if (initializer !== undefined) return translateExpression(initializer, { vars: new Map(), refs: new Map(), actingUser: scope.actingUser }, context);
    unsupported(expression, '知らない名前');
  }
  if (expression.kind === ts.SyntaxKind.NullKeyword) return { code: 'Null', type: NULL };
  if (expression.kind === ts.SyntaxKind.TrueKeyword) return { code: 'TRUE', type: BOOL };
  if (expression.kind === ts.SyntaxKind.FalseKeyword) return { code: 'FALSE', type: BOOL };
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return { code: tlaString(expression.text), type: VALUE };
  if (ts.isNumericLiteral(expression)) return { code: expression.text, type: VALUE };
  if (ts.isPrefixUnaryExpression(expression) && expression.operator === ts.SyntaxKind.ExclamationToken) {
    return { code: `~(${asBool(translateExpression(expression.operand, scope, context))})`, type: BOOL };
  }
  if (ts.isConditionalExpression(expression)) {
    const condition = asBool(translateExpression(expression.condition, scope, context));
    const whenTrue = translateExpression(expression.whenTrue, scope, context);
    const whenFalse = translateExpression(expression.whenFalse, scope, context);
    return { code: `(IF ${condition} THEN ${whenTrue.code} ELSE ${whenFalse.code})`, type: joinTypes(whenTrue.type, whenFalse.type, expression) };
  }
  if (ts.isBinaryExpression(expression)) {
    const operator = expression.operatorToken.kind;
    if (operator === ts.SyntaxKind.QuestionQuestionToken) {
      const left = translateExpression(expression.left, scope, context);
      const right = translateExpression(expression.right, scope, context);
      const name = `n${fresh(context, '')}`;
      return { code: `(LET ${name} == ${left.code} IN IF ${name} = Null THEN ${right.code} ELSE ${name})`, type: joinTypes(left.type, right.type, expression) };
    }
    if (operator === ts.SyntaxKind.AmpersandAmpersandToken || operator === ts.SyntaxKind.BarBarToken) {
      const left = asBool(translateExpression(expression.left, scope, context));
      const right = asBool(translateExpression(expression.right, scope, context));
      return { code: `(${left} ${operator === ts.SyntaxKind.AmpersandAmpersandToken ? '/\\' : '\\/'} ${right})`, type: BOOL };
    }
    const equal = operator === ts.SyntaxKind.EqualsEqualsEqualsToken || operator === ts.SyntaxKind.EqualsEqualsToken;
    const notEqual = operator === ts.SyntaxKind.ExclamationEqualsEqualsToken || operator === ts.SyntaxKind.ExclamationEqualsToken;
    if (equal || notEqual) {
      for (const [a, b] of [[expression.left, expression.right], [expression.right, expression.left]] as const) {
        if (isUserId(a, scope)) {
          const field = rowField(b, scope);
          if (field !== null) context.userFields.add(field);
        }
      }
      const left = translateExpression(expression.left, scope, context);
      const right = translateExpression(expression.right, scope, context);
      return { code: `((${left.code}) ${equal ? '=' : '#'} (${right.code}))`, type: BOOL };
    }
    unsupported(expression, '訳せない演算子。権限の判定には === !== && || ?? を使う');
  }
  if (ts.isPropertyAccessExpression(expression)) {
    const target = translateExpression(expression.expression, scope, context);
    const field = expression.name.text;
    let type: Type;
    if (target.type.kind === 'user') {
      if (field !== 'id') unsupported(expression, 'User は id だけを持つ');
      type = VALUE;
    } else if (target.type.kind === 'row') {
      type = fieldType(context, target.type.table, field, expression);
      if (type.kind === 'bool') context.readBooleans.add(`${target.type.table}.${field}`);
    } else if (target.type.kind === 'record') {
      const found = target.type.fields.get(field);
      if (found === undefined) unsupported(expression, `${field} を返さない`);
      type = found;
    } else {
      unsupported(expression, `フィールドを読めない値 (訳せるのは表の行と User とオブジェクトの literal のフィールド。文字列や配列の ${field} は訳さない)`);
    }
    if (expression.questionDotToken !== undefined) {
      // a?.b は a が無ければ無い。真偽値でも無いことがあるので値として扱う。
      return { code: `(IF (${target.code}) = Null THEN Null ELSE (${target.code}).${field})`, type: VALUE };
    }
    return { code: `(${target.code}).${field}`, type };
  }
  if (ts.isElementAccessExpression(expression)) {
    const target = translateExpression(expression.expression, scope, context);
    const index = unwrap(expression.argumentExpression);
    if (target.type.kind === 'rows' && ts.isNumericLiteral(index) && index.text === '0') {
      // findMany の答えの先頭。順番は持たない。一意な組で 1 件に絞れる前提で 1 つ選ぶ。
      return { code: `First(${target.code})`, type: { kind: 'row', table: target.type.table } };
    }
    unsupported(expression, '[0] 以外の添字');
  }
  if (ts.isObjectLiteralExpression(expression)) {
    const fields = new Map<string, Type>();
    const parts: string[] = [];
    for (const property of expression.properties) {
      if (ts.isPropertyAssignment(property) && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))) {
        const value = translateExpression(property.initializer, scope, context);
        fields.set(property.name.text, value.type);
        parts.push(`${property.name.text} |-> ${value.code}`);
      } else if (ts.isShorthandPropertyAssignment(property)) {
        const value = translateExpression(property.name, scope, context);
        fields.set(property.name.text, value.type);
        parts.push(`${property.name.text} |-> ${value.code}`);
      } else {
        unsupported(property, '訳せないオブジェクトの項目');
      }
    }
    if (parts.length === 0) return { code: 'Null', type: VALUE };
    return { code: `[${parts.join(', ')}]`, type: { kind: 'record', fields } };
  }
  if (ts.isArrayLiteralExpression(expression)) {
    let element: Type = NULL;
    const items = expression.elements.map((item) => {
      if (ts.isSpreadElement(item) || ts.isOmittedExpression(item)) unsupported(item, '配列の literal の展開と空きは訳さない');
      const value = translateExpression(item, scope, context);
      element = joinTypes(element, value.type, item);
      return value.code;
    });
    return { code: `<<${items.join(', ')}>>`, type: { kind: 'list', element } };
  }
  if (ts.isCallExpression(expression) && ts.isPropertyAccessExpression(expression.expression)) {
    const method = expression.expression.name.text;
    if (method === 'find' || method === 'some' || method === 'includes') {
      const list = translateExpression(expression.expression.expression, scope, context);
      if (list.type.kind !== 'list') unsupported(expression, `${method} は配列の literal (最上位の const を含む) にだけ訳す`);
      return translateListMethod(method, list as Typed & { type: { kind: 'list' } }, expression, scope, context);
    }
  }
  if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)) {
    const decl = context.lookup(expression, expression.expression.text);
    if (decl !== undefined) {
      if (decl.async) unsupported(expression, 'async 関数を式の中で呼ぶ形は訳さない (await を文の頭に置く)');
      return callFunction(decl, expression, scope, context);
    }
  }
  if (ts.isAwaitExpression(expression)) {
    const call = dbCall(expression.expression);
    if (call !== null) return translateDbRead(call, scope, context);
  }
  unsupported(expression, `訳せない式。権限の判定に使う値は ${TRANSLATABLE} で書く`);
}

/** 1 つの名前を受けて式を返すアロー関数 (x) => 式 か (x) => { return 式 } の名前と式。 */
function predicate(node: ts.Expression | undefined, call: ts.CallExpression): { name: string; body: ts.Expression } {
  const fn = node === undefined ? undefined : unwrap(node);
  if (fn !== undefined && (ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) && fn.parameters.length === 1) {
    const [param] = fn.parameters;
    let body: ts.Node = fn.body;
    if (ts.isBlock(body) && body.statements.length === 1) {
      const [only] = body.statements;
      if (only !== undefined && ts.isReturnStatement(only) && only.expression !== undefined) body = only.expression;
    }
    if (param !== undefined && ts.isIdentifier(param.name) && !ts.isBlock(body)) return { name: param.name.text, body: body as ts.Expression };
  }
  return unsupported(call, 'find と some には (x) => 式 を 1 つ渡す');
}

/**
 * 配列の find/some/includes。列 xs の添字 i で回す。
 * find は条件を満たす最初の要素 (無ければ Null)。順番どおりに最初を選ぶ。
 */
function translateListMethod(method: string, list: Typed & { type: { kind: 'list' } }, call: ts.CallExpression, scope: Scope, context: Context): Typed {
  const n = fresh(context, '');
  const [xs, i, j, p, x] = ['xs', 'i', 'j', 'p', 'x'].map((name) => `${name}${n}`) as [string, string, string, string, string];
  if (method === 'includes') {
    const [arg] = call.arguments;
    if (arg === undefined || call.arguments.length !== 1) unsupported(call, 'includes には値を 1 つ渡す');
    const value = translateExpression(arg, scope, context);
    return { code: `(LET ${xs} == ${list.code} IN \\E ${i} \\in DOMAIN ${xs} : ${xs}[${i}] = ${value.code})`, type: BOOL };
  }
  if (call.arguments.length !== 1) unsupported(call, `${method} には (x) => 式 を 1 つ渡す`);
  const { name, body } = predicate(call.arguments[0], call);
  const inner = new Scope2(scope);
  inner.vars.set(name, { code: x, type: list.type.element });
  const test = asBool(translateExpression(body, inner, context));
  const head = `LET ${xs} == ${list.code} ${p}(${x}) == ${test} IN`;
  if (method === 'some') return { code: `(${head} \\E ${i} \\in DOMAIN ${xs} : ${p}(${xs}[${i}]))`, type: BOOL };
  return {
    code: `(${head} IF \\E ${i} \\in DOMAIN ${xs} : ${p}(${xs}[${i}]) THEN ${xs}[CHOOSE ${i} \\in DOMAIN ${xs} : ${p}(${xs}[${i}]) /\\ \\A ${j} \\in DOMAIN ${xs} : ${j} < ${i} => ~${p}(${xs}[${j}])] ELSE Null)`,
    type: list.type.element,
  };
}

function translateDbRead(read: { table: string; method: string; call: ts.CallExpression }, scope: Scope, context: Context): Typed {
  const { table, method, call } = read;
  if (!context.schema.tables.has(table)) unsupported(call, `db.ts に ${table} が無い`);
  context.readTables.add(table);
  const variable = tableVar(table);
  if (method === 'get') {
    const [id] = call.arguments;
    if (id === undefined) unsupported(call, 'get に id が無い');
    return { code: `Get(${variable}, ${translateExpression(id, scope, context).code})`, type: { kind: 'row', table } };
  }
  if (method === 'findMany') {
    const [options] = call.arguments;
    const conditions: string[] = [];
    if (options !== undefined) {
      const literal = unwrap(options);
      if (!ts.isObjectLiteralExpression(literal)) unsupported(options, 'findMany の引数はオブジェクトで書く');
      for (const property of literal.properties) {
        const name = property.name !== undefined && ts.isIdentifier(property.name) ? property.name.text : '';
        if (name === 'orderBy' || name === 'take' || name === 'limit' || name === 'select') continue;
        if (name !== 'where' || !ts.isPropertyAssignment(property)) unsupported(property, 'findMany の where 以外');
        const whereLiteral = unwrap(property.initializer);
        if (!ts.isObjectLiteralExpression(whereLiteral)) unsupported(property.initializer, 'where はオブジェクトで書く');
        for (const condition of whereLiteral.properties) {
          let field: string;
          let value: ts.Expression;
          if (ts.isPropertyAssignment(condition) && ts.isIdentifier(condition.name)) {
            field = condition.name.text;
            value = condition.initializer;
          } else if (ts.isShorthandPropertyAssignment(condition)) {
            field = condition.name.text;
            value = condition.name;
          } else {
            unsupported(condition, '訳せない where の項目');
          }
          const type = fieldType(context, table, field, condition);
          if (type.kind === 'bool') context.readBooleans.add(`${table}.${field}`);
          if (isUserId(value, scope)) context.userFields.add(`${table}.${field}`);
          conditions.push(`${variable}[k].${field} = ${translateExpression(value, scope, context).code}`);
        }
      }
    }
    const filter = conditions.length === 0 ? 'TRUE' : conditions.join(' /\\ ');
    return { code: `{${variable}[j] : j \\in {k \\in DOMAIN ${variable} : ${filter}}}`, type: { kind: 'rows', table } };
  }
  unsupported(call, `db.${table}.${method} は訳さない`);
}

/** await <async 関数>(...) なら関数と呼び出し。 */
function asyncCall(node: ts.Expression, context: Context): { decl: FunctionDecl; call: ts.CallExpression } | null {
  const expression = unwrap(node);
  if (!ts.isAwaitExpression(expression)) return null;
  const inner = unwrap(expression.expression);
  if (ts.isCallExpression(inner) && ts.isIdentifier(inner.expression)) {
    const decl = context.lookup(inner, inner.expression.text);
    if (decl !== undefined && decl.async) return { decl, call: inner };
  }
  return null;
}

function isCallTo(node: ts.Expression, name: string): boolean {
  let expression = unwrap(node);
  if (ts.isAwaitExpression(expression)) expression = unwrap(expression.expression);
  return ts.isCallExpression(expression) && ts.isIdentifier(expression.expression) && expression.expression.text === name;
}

/** ブロックか 1 つの文を文の列にする。 */
function statementsOf(statement: ts.Statement): readonly ts.Statement[] {
  return ts.isBlock(statement) ? statement.statements : [statement];
}

/** if (cond) forbidden(); の形か。 */
function forbiddenBranch(statement: ts.IfStatement): boolean {
  if (statement.elseStatement !== undefined) return false;
  const body = statementsOf(statement.thenStatement);
  if (body.length !== 1) return false;
  const only = body[0] as ts.Statement;
  if (ts.isExpressionStatement(only)) return isCallTo(only.expression, 'forbidden');
  if (ts.isReturnStatement(only) && only.expression !== undefined) return isCallTo(only.expression, 'forbidden');
  if (ts.isThrowStatement(only)) return isCallTo(only.expression, 'forbidden');
  return false;
}

/** if (cond) throw new X(...); の形 (forbidden() でない throw)。入力の検査とみなす。 */
function throwBranch(statement: ts.IfStatement): boolean {
  if (statement.elseStatement !== undefined) return false;
  const body = statementsOf(statement.thenStatement);
  const only = body[0];
  return body.length === 1 && only !== undefined && ts.isThrowStatement(only) && !isCallTo(only.expression, 'forbidden');
}

/**
 * 真なら条件も必ず真になる式を訳す (この式で Deny にしても、コードが throw しない場合を拒否しない)。
 * 訳せない部分は偽とみなす。a || b は訳せる方だけを残す。ほかの形はすべて訳せなければ null。
 */
function surelyTrue(node: ts.Expression, scope: Scope, context: Context): string | null {
  try {
    return asBool(translateExpression(node, scope, context));
  } catch (error) {
    if (!(error instanceof UnsupportedError)) throw error;
  }
  const expression = unwrap(node);
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.BarBarToken) {
    const parts = [surelyTrue(expression.left, scope, context), surelyTrue(expression.right, scope, context)].filter((part) => part !== null);
    return parts.length === 0 ? null : `(${parts.join(' \\/ ')})`;
  }
  return null;
}

function excerpt(node: ts.Node): string {
  return `${where(node)}: ${node.getText().replace(/\s+/g, ' ').slice(0, 120)}`;
}

/** if (cond) return x; の形なら return の文。 */
function returnBranch(statement: ts.IfStatement): ts.ReturnStatement | null {
  if (statement.elseStatement !== undefined) return null;
  const body = statementsOf(statement.thenStatement);
  const only = body[0];
  return body.length === 1 && only !== undefined && ts.isReturnStatement(only) ? only : null;
}

function fresh(context: Context, prefix: string): string {
  context.counter.value += 1;
  return `${prefix}${context.counter.value}`;
}

export interface Translated {
  /** [ok |-> BOOLEAN, val |-> ...] を返す TLA+ の式。 */
  readonly code: string;
  readonly returns: Type;
}

/** const [x] = <rows> の x。ほかの分割代入は断る。 */
function firstOfRows(declaration: ts.VariableDeclaration, scope: Scope, context: Context): { name: string; value: Typed } | null {
  if (!ts.isArrayBindingPattern(declaration.name)) return null;
  const elements = declaration.name.elements;
  const only = elements[0];
  if (elements.length !== 1 || only === undefined || !ts.isBindingElement(only) || !ts.isIdentifier(only.name) || only.dotDotDotToken !== undefined || only.initializer !== undefined) {
    unsupported(declaration, '配列の分割代入は const [x] = ... の 1 つだけを訳す');
  }
  if (declaration.initializer === undefined) unsupported(declaration, '初期値の無い宣言');
  const rows = translateExpression(declaration.initializer, scope, context);
  if (rows.type.kind !== 'rows') unsupported(declaration, '配列の分割代入は findMany の答えだけを訳す');
  return { name: only.name.text, value: { code: `First(${rows.code})`, type: { kind: 'row', table: rows.type.table } } };
}

/**
 * async 関数とサーバー部の文の列を訳す。forbidden() は Deny になる。return か最後まで行けば Allow(返す値) になる。
 * サーバー部では useReactiveState の前までを渡す。
 */
export function translateStatements(statements: readonly ts.Statement[], scope: Scope, context: Context, tail?: (scope: Scope) => Typed): Translated {
  const [first, ...rest] = statements;
  if (first === undefined) {
    if (tail === undefined) return { code: 'Allow(Null)', returns: NULL };
    const value = tail(scope);
    return { code: `Allow(${value.code})`, returns: value.type };
  }
  if (ts.isReturnStatement(first)) {
    if (first.expression === undefined) return { code: 'Allow(Null)', returns: NULL };
    let value: Typed;
    try {
      value = translateExpression(first.expression, scope, context);
    } catch (error) {
      // 返す値が訳せなければ訳さない値として返す。呼ぶ側がその値を権限の判定に使ったら止まる。
      if (!(error instanceof UnsupportedError)) throw error;
      value = opaque(error);
    }
    return { code: `Allow(${value.code})`, returns: value.type };
  }
  if (ts.isIfStatement(first)) {
    const condition = (): string => asBool(translateExpression(first.expression, scope, context));
    if (forbiddenBranch(first)) {
      const test = condition();
      const next = translateStatements(rest, scope, context, tail);
      return { code: `IF ${test} THEN Deny ELSE ${next.code}`, returns: next.returns };
    }
    if (throwBranch(first)) {
      // 入力の検査。訳せる部分は Deny にする。訳せない部分は対象外にする (書き込みが通る道が増えるだけ)。
      let test: string | null;
      try {
        test = condition();
      } catch (error) {
        if (!(error instanceof UnsupportedError)) throw error;
        test = surelyTrue(first.expression, scope, context);
        context.abstracted.push(`${excerpt(first)} (${test === null ? '条件を訳せないので throw しないとみなす' : '条件の訳せない部分では throw しないとみなす'})`);
      }
      const next = translateStatements(rest, scope, context, tail);
      return { code: test === null ? next.code : `IF ${test} THEN Deny ELSE ${next.code}`, returns: next.returns };
    }
    const early = returnBranch(first);
    if (early !== null) {
      const test = condition();
      const value = early.expression === undefined ? { code: 'Null', type: NULL } : translateExpression(early.expression, scope, context);
      const next = translateStatements(rest, scope, context, tail);
      return { code: `IF ${test} THEN Allow(${value.code}) ELSE ${next.code}`, returns: joinTypes(value.type, next.returns, first) };
    }
    unsupported(first, 'if は「条件なら forbidden()」か「条件なら return」の形だけを訳す');
  }
  if (ts.isExpressionStatement(first)) {
    if (isCallTo(first.expression, 'forbidden')) return { code: 'Deny', returns: NULL };
    const call = asyncCall(first.expression, context);
    if (call === null) unsupported(first, '訳せない文 (await した権限の関数の呼び出しではない)');
    const result = callFunction(call.decl, call.call, scope, context);
    const name = fresh(context, 'r');
    const next = translateStatements(rest, scope, context, tail);
    return { code: `LET ${name} == ${result.code} IN IF ~${name}.ok THEN Deny ELSE ${next.code}`, returns: next.returns };
  }
  if (ts.isVariableStatement(first)) {
    const declarations = first.declarationList.declarations;
    if (declarations.length !== 1) unsupported(first, '1 つの文で 1 つだけ宣言する');
    const declaration = declarations[0] as ts.VariableDeclaration;
    const destructured = firstOfRows(declaration, scope, context);
    if (destructured !== null) {
      const local = `v_${destructured.name}_${fresh(context, '')}`;
      scope.vars.set(destructured.name, { code: local, type: destructured.value.type });
      const next = translateStatements(rest, scope, context, tail);
      return { code: `LET ${local} == ${destructured.value.code} IN ${next.code}`, returns: next.returns };
    }
    if (!ts.isIdentifier(declaration.name) || declaration.initializer === undefined) unsupported(first, 'オブジェクトの分割代入や初期値の無い宣言');
    const name = declaration.name.text;
    const initializer = declaration.initializer;
    if (isCallTo(initializer, 'requireUser')) {
      if (scope.actorUsed !== undefined) scope.actorUsed.value = true;
      scope.vars.set(name, { code: `[id |-> ${scope.actingUser}]`, type: USER });
      return translateStatements(rest, scope, context, tail);
    }
    const ref = dbCall(initializer);
    if (ref !== null && ref.method === 'ref') {
      const [id] = ref.call.arguments;
      if (id === undefined) unsupported(initializer, 'ref に id が無い');
      scope.refs.set(name, { table: ref.table, id: translateExpression(id, scope, context) });
      return translateStatements(rest, scope, context, tail);
    }
    const call = asyncCall(initializer, context);
    if (call !== null) {
      const result = callFunction(call.decl, call.call, scope, context);
      const resultName = fresh(context, 'r');
      const local = `v_${name}_${context.counter.value}`;
      scope.vars.set(name, { code: local, type: result.returns });
      const next = translateStatements(rest, scope, context, tail);
      return {
        code: `LET ${resultName} == ${result.code} IN IF ~${resultName}.ok THEN Deny ELSE LET ${local} == ${resultName}.val IN ${next.code}`,
        returns: next.returns,
      };
    }
    let value: Typed;
    try {
      value = translateExpression(initializer, scope, context);
    } catch (error) {
      // 訳せない値 (表示や入力の検査のための読み取りなど) は訳さない値として持つ。権限の判定に使われたら止まる。
      if (!(error instanceof UnsupportedError)) throw error;
      scope.vars.set(name, opaque(error));
      return translateStatements(rest, scope, context, tail);
    }
    const local = `v_${name}_${fresh(context, '')}`;
    scope.vars.set(name, { code: local, type: value.type });
    const next = translateStatements(rest, scope, context, tail);
    return { code: `LET ${local} == ${value.code} IN ${next.code}`, returns: next.returns };
  }
  unsupported(first, '訳せない文');
}

/** 文の列がどの道でも return で終わるか。 */
function alwaysReturns(statements: readonly ts.Statement[]): boolean {
  return statements.some((statement) => ts.isReturnStatement(statement)
    || (ts.isIfStatement(statement) && statement.elseStatement !== undefined
      && alwaysReturns(statementsOf(statement.thenStatement)) && alwaysReturns(statementsOf(statement.elseStatement))));
}

/**
 * 純粋関数の本体を値の式に訳す。訳すのは次の文だけ。
 * - return 式
 * - if (条件) { ...return } と else
 * - const 名前 = 式
 */
export function translatePure(statements: readonly ts.Statement[], scope: Scope, context: Context): Typed {
  const [first, ...rest] = statements;
  if (first === undefined) return { code: 'Null', type: NULL };
  if (ts.isReturnStatement(first)) {
    if (first.expression === undefined) return { code: 'Null', type: NULL };
    return translateExpression(first.expression, scope, context);
  }
  if (ts.isIfStatement(first)) {
    const thenStatements = statementsOf(first.thenStatement);
    if (!alwaysReturns(thenStatements)) unsupported(first, '純粋関数の if は then の枝で必ず return する形だけを訳す');
    const condition = asBool(translateExpression(first.expression, scope, context));
    const whenTrue = translatePure(thenStatements, new Scope2(scope), context);
    const elseStatements = first.elseStatement === undefined ? rest : [...statementsOf(first.elseStatement), ...rest];
    const whenFalse = translatePure(elseStatements, new Scope2(scope), context);
    return { code: `(IF ${condition} THEN ${whenTrue.code} ELSE ${whenFalse.code})`, type: joinTypes(whenTrue.type, whenFalse.type, first) };
  }
  if (ts.isVariableStatement(first)) {
    if ((first.declarationList.flags & ts.NodeFlags.Const) === 0) unsupported(first, '純粋関数の中の let と var は訳さない');
    const declarations = first.declarationList.declarations;
    const declaration = declarations[0];
    if (declarations.length !== 1 || declaration === undefined || !ts.isIdentifier(declaration.name) || declaration.initializer === undefined) {
      unsupported(first, '純粋関数の中では const 名前 = 式 を 1 つずつ書く');
    }
    const value = translateExpression(declaration.initializer, scope, context);
    const local = `v_${declaration.name.text}_${fresh(context, '')}`;
    scope.vars.set(declaration.name.text, { code: local, type: value.type });
    const next = translatePure(rest, scope, context);
    return { code: `(LET ${local} == ${value.code} IN ${next.code})`, type: next.type };
  }
  unsupported(first, '純粋関数の中のこの文は訳さない');
}

/** 枝ごとの名前の表 (if の中の const が外に漏れないように写す)。 */
class Scope2 implements Scope {
  readonly vars: Map<string, Typed>;
  readonly refs: Map<string, { readonly table: string; readonly id: Typed }>;
  readonly actingUser: string;
  readonly actorUsed?: { value: boolean };
  constructor(parent: Scope) {
    this.vars = new Map(parent.vars);
    this.refs = new Map(parent.refs);
    this.actingUser = parent.actingUser;
    if (parent.actorUsed !== undefined) this.actorUsed = parent.actorUsed;
  }
}

/** 関数の呼び出しを訳す。async なら [ok, val] の式。純粋関数なら値の式。 */
function callFunction(decl: FunctionDecl, call: ts.CallExpression, scope: Scope, context: Context): Typed & { returns: Type } {
  if (call.arguments.length !== decl.params.length) unsupported(call, `${decl.name} は ${decl.params.length} 個の引数を受ける。省略や余りは訳さない`);
  const args = call.arguments.map((argument) => {
    if (ts.isSpreadElement(argument)) unsupported(argument, '引数の展開は訳さない');
    return translateExpression(argument, scope, context);
  });
  const fn = translateFunction(decl, args.map((arg) => arg.type), context);
  const codes = args.map((arg) => arg.code);
  if (fn.actor) {
    if (scope.actorUsed !== undefined) scope.actorUsed.value = true;
    codes.unshift(scope.actingUser);
  }
  const code = `${fn.op}(${codes.join(', ')})`;
  return fn.async ? { code, type: VALUE, returns: fn.returns } : { code, type: fn.returns, returns: fn.returns };
}

/** 関数を引数の型ごとに 1 度だけ訳す。中で呼ぶ関数も先に訳す。 */
export function translateFunction(decl: FunctionDecl, argTypes: readonly Type[], context: Context): TranslatedFunction {
  const key = `${decl.key}(${argTypes.map(typeKey).join(', ')})`;
  const done = context.translated.get(key);
  if (done !== undefined) return done;
  if (context.inProgress.has(key)) unsupported(decl.node, '再帰する関数は訳さない');
  context.inProgress.add(key);
  const actorUsed = { value: false };
  const scope: Scope = { vars: new Map(), refs: new Map(), actingUser: 'a_acting', actorUsed };
  const params = decl.params.map((param, index) => {
    scope.vars.set(param, { code: `a_${param}`, type: argTypes[index] ?? VALUE });
    return `a_${param}`;
  });
  const body = decl.async ? translateStatements(decl.body, scope, context) : translatePure(decl.body, scope, context);
  context.inProgress.delete(key);
  const all = actorUsed.value ? ['a_acting', ...params] : params;
  const returns = 'returns' in body ? body.returns : body.type;
  // 引数の型が違っても同じ式になれば同じ演算子を使う。
  for (const other of context.translated.values()) {
    if (other.key === decl.key && other.body === body.code && other.actor === actorUsed.value && typeKey(other.returns) === typeKey(returns)) {
      context.translated.set(key, other);
      return other;
    }
  }
  const base = `${decl.async ? 'H' : 'F'}_${decl.name}`;
  let op = base;
  for (let n = 2; context.operators.has(op); n += 1) op = `${base}_${n}`;
  context.operators.set(op, key);
  const translated: TranslatedFunction = {
    op,
    key: decl.key,
    body: body.code,
    definition: `\\* ${decl.key}\n${op}(${all.join(', ')}) ==\n  ${body.code}`,
    returns,
    async: decl.async,
    actor: actorUsed.value,
  };
  context.translated.set(key, translated);
  return translated;
}
