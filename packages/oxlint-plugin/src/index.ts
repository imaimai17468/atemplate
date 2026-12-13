/**
 * atemplate の oxlint プラグイン。コンパイラと react-doctor と Next.js のビルドで止まらない規則違反を落とす。
 * エラー文には直し方と出典を書く。実行時の依存は持たない（definePlugin は型のためだけの恒等関数）。
 *
 * 規則（設計 5 章の 2 段目）:
 * - core-no-io: domain/ に React・Next.js・Node・reactive-state・data を持ち込まない。時計や乱数も使わない。
 * - operation-transaction: サーバー操作の権限チェックと書き込みは db.transaction の中に置く。
 * - setter-write-check: フィールドの setter を使うコンポーネントは、サーバー部で書く権限を確かめる。
 * - client-imports-server: 'use client' のファイルはサーバーのモジュールを読み込まない。
 * - no-session-in-use-cache: 'use cache' の中でセッションやリクエストを読まない。
 * - one-root-per-page: ページとレイアウトは reactive の root を 1 つにまとめる。
 */

/** oxlint が渡す ESTree の節。使うところだけを型にする。 */
interface Node {
  readonly type: string;
  readonly [key: string]: unknown;
}

interface Context {
  readonly filename: string;
  readonly options: readonly unknown[];
  readonly sourceCode: { getText(node?: Node): string };
  report(descriptor: { node: Node; message: string }): void;
}

type Visitor = Partial<Record<string, (node: Node) => void>>;

interface Rule {
  readonly meta: { readonly type: 'problem' | 'suggestion'; readonly docs: { readonly description: string }; readonly schema?: readonly unknown[] };
  create(context: Context): Visitor;
}

const DOCS = 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/';

function posix(file: string): string {
  return file.replaceAll('\\', '/');
}

function isNode(value: unknown): value is Node {
  return typeof value === 'object' && value !== null && typeof (value as { type?: unknown }).type === 'string';
}

/** 子の節を順に見る。ancestors は根から親までの並び。 */
function walk(node: Node, visit: (node: Node, ancestors: readonly Node[]) => void, ancestors: Node[] = []): void {
  visit(node, ancestors);
  ancestors.push(node);
  for (const [key, value] of Object.entries(node)) {
    if (key === 'parent') continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) walk(item, visit, ancestors);
    } else if (isNode(value)) walk(value, visit, ancestors);
  }
  ancestors.pop();
}

function directives(program: Node): string[] {
  const body = program.body as Node[];
  const out: string[] = [];
  for (const statement of body) {
    if (statement.type !== 'ExpressionStatement' || typeof statement.directive !== 'string') break;
    out.push(statement.directive);
  }
  return out;
}

function functionDirectives(fn: Node): string[] {
  const body = fn.body as Node | undefined;
  if (body?.type !== 'BlockStatement') return [];
  return directives(body);
}

function calleeName(call: Node): string | null {
  const callee = call.callee as Node;
  if (callee.type === 'Identifier') return callee.name as string;
  if (callee.type === 'MemberExpression' && (callee.property as Node).type === 'Identifier') return (callee.property as Node).name as string;
  return null;
}

/** `db.<table>.<method>(...)` の method。`db.transaction(...)` は 'transaction'。 */
function dbMethod(call: Node): string | null {
  let node = call.callee as Node;
  if (node.type !== 'MemberExpression') return null;
  const property = node.property as Node;
  const method = property.type === 'Identifier' ? (property.name as string) : null;
  while (node.type === 'MemberExpression') node = node.object as Node;
  return node.type === 'Identifier' && node.name === 'db' ? method : null;
}

function importSource(node: Node): string | null {
  const source = node.source as Node | null | undefined;
  return source?.type === 'Literal' && typeof source.value === 'string' ? source.value : null;
}

const isFunction = (node: Node): boolean =>
  node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression';

// ---------------------------------------------------------------------------

const CORE_BANNED: ReadonlyArray<[RegExp, string]> = [
  [/^(react|react-dom)(\/|$)/, 'UI は features/ か shared/ に置く'],
  [/^next(\/|$)/, 'Next.js の API は app/ か features/ に置く'],
  [/^(node:|fs$|path$|child_process$|crypto$)/, '入出力は data/ に置く'],
  [/^@arkorlab\/reactive-state/, 'reactive-state は data/ と features/ で使う'],
  [/^framework\//, 'useReactiveState は .reactive.tsx で使う'],
  [/^@\/(data|features|app|shared)(\/|$)/, 'domain は何にも依存しない。依存の向きは app → features → domain、data → domain'],
];

const CORE_IMPURE: ReadonlyArray<[(node: Node) => boolean, string]> = [
  [(node) => node.type === 'CallExpression' && (node.callee as Node).type === 'Identifier' && (node.callee as Node).name === 'fetch', 'fetch は入出力'],
  [(node) => node.type === 'MemberExpression' && (node.object as Node).type === 'Identifier' && (node.object as Node).name === 'process', 'process は環境'],
  [
    (node) =>
      node.type === 'MemberExpression' &&
      (node.object as Node).type === 'Identifier' &&
      ['Math', 'Date'].includes((node.object as Node).name as string) &&
      ['random', 'now'].includes(((node.property as Node).name as string) ?? ''),
    '時計と乱数は答えが毎回変わる',
  ],
  [(node) => node.type === 'NewExpression' && (node.callee as Node).name === 'Date' && (node.arguments as Node[]).length === 0, '時計は答えが毎回変わる'],
];

const coreNoIo: Rule = {
  meta: { type: 'problem', docs: { description: 'domain/ は純粋関数だけにする（Functional Core）' } },
  create(context) {
    if (!posix(context.filename).includes('/src/domain/') || /\.test\.tsx?$/.test(context.filename)) return {};
    const check = (node: Node): void => {
      const source = importSource(node);
      if (source === null || node.importKind === 'type' || node.exportKind === 'type') return;
      const hit = CORE_BANNED.find(([pattern]) => pattern.test(source));
      if (hit !== undefined) {
        context.report({
          node,
          message: `domain/ は Core なので ${source} を読み込めません。${hit[1]}。domain は引数だけから答えを返す純粋関数にします。`,
        });
      }
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
      Program(program) {
        walk(program, (node) => {
          const hit = CORE_IMPURE.find(([test]) => test(node));
          if (hit !== undefined) {
            context.report({ node, message: `domain/ は Core なので ${hit[1]}ものを使えません。値は呼ぶ側（data/ や features/ の Shell）から引数で渡します。` });
          }
        });
      },
    };
  },
};

// ---------------------------------------------------------------------------

const GUARDS = /^(assert\w+|require\w+|forbidden|refuse)$/;
const WRITES = new Set(['insert', 'update', 'delete', 'upsert', 'set', 'insertMany', 'updateMany', 'deleteMany']);

function insideTransaction(ancestors: readonly Node[]): boolean {
  for (let index = ancestors.length - 1; index > 0; index -= 1) {
    const node = ancestors[index] as Node;
    const parent = ancestors[index - 1] as Node;
    if ((node.type === 'ArrowFunctionExpression' || node.type === 'FunctionExpression') && parent.type === 'CallExpression' && dbMethod(parent) === 'transaction') {
      return true;
    }
  }
  return false;
}

function exportedFunctions(program: Node): Array<{ name: string; fn: Node }> {
  const out: Array<{ name: string; fn: Node }> = [];
  for (const statement of program.body as Node[]) {
    if (statement.type !== 'ExportNamedDeclaration' && statement.type !== 'ExportDefaultDeclaration') continue;
    const declaration = statement.declaration as Node | null;
    if (declaration === null) continue;
    if (isFunction(declaration)) out.push({ name: ((declaration.id as Node | null)?.name as string) ?? 'default', fn: declaration });
    if (declaration.type === 'VariableDeclaration') {
      for (const declarator of declaration.declarations as Node[]) {
        const init = declarator.init as Node | null;
        if (init !== null && isFunction(init)) out.push({ name: (declarator.id as Node).name as string, fn: init });
      }
    }
  }
  return out;
}

const operationTransaction: Rule = {
  meta: { type: 'problem', docs: { description: 'サーバー操作の権限チェックと書き込みは db.transaction の中に置く' } },
  create(context) {
    return {
      Program(program) {
        const file = posix(context.filename);
        if (!directives(program).includes('use server') && !file.endsWith('.operations.ts')) return;
        for (const { name, fn } of exportedFunctions(program)) {
          walk(fn, (node, ancestors) => {
            if (node.type !== 'CallExpression') return;
            const method = dbMethod(node);
            const callee = calleeName(node);
            const isWrite = method !== null && WRITES.has(method);
            const isGuard = method === null && callee !== null && GUARDS.test(callee);
            if ((isWrite || isGuard) && !insideTransaction(ancestors)) {
              context.report({
                node,
                message:
                  `${name}: ${isWrite ? `db.${method} の書き込み` : `${callee} の権限チェック`}が db.transaction の外にあります。` +
                  '権限チェックと書き込みを同じ `await db.transaction(async () => { ... })` の中に置きます。外で確認すると、確認の後に権限が変わっても書き込めてしまいます。' +
                  `出典: ${DOCS}concepts/server-operations.md`,
              });
            }
          });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------

const WRITE_GUARDS = /^(assert(Can(Edit|Write|Manage|Update|Delete|Change)\w*|Owns\w*|Admin\w*)|require(Edit|Write|Owner|Admin)\w*)$/;

function isUseReactiveState(node: Node): boolean {
  return node.type === 'CallExpression' && (node.callee as Node).type === 'Identifier' && (node.callee as Node).name === 'useReactiveState';
}

function contains(node: Node, test: (node: Node) => boolean): boolean {
  let found = false;
  walk(node, (each) => {
    if (!found && test(each)) found = true;
  });
  return found;
}

function rootIdentifier(node: Node): string | null {
  let current = node;
  while (current.type === 'MemberExpression') current = current.object as Node;
  return current.type === 'Identifier' ? (current.name as string) : null;
}

const setterWriteCheck: Rule = {
  meta: {
    type: 'problem',
    docs: { description: 'フィールドの setter を使うコンポーネントはサーバー部で書き込み権限を確認する' },
    schema: [{ type: 'object', properties: { writeGuards: { type: 'string' } }, additionalProperties: false }],
  },
  create(context) {
    if (!context.filename.endsWith('.reactive.tsx')) return {};
    const option = context.options[0] as { writeGuards?: string } | undefined;
    const writeGuards = option?.writeGuards === undefined ? WRITE_GUARDS : new RegExp(option.writeGuards);
    return {
      ExportDefaultDeclaration(statement) {
        const fn = statement.declaration as Node;
        if (!isFunction(fn) || (fn.body as Node).type !== 'BlockStatement') return;
        const body = (fn.body as Node).body as Node[];
        const firstState = body.findIndex((each) => contains(each, isUseReactiveState));
        if (firstState < 0) return;
        const dbVariables = new Set<string>();
        const called: string[] = [];
        let conditionalForbidden = false;
        for (const each of body.slice(0, firstState)) {
          walk(each, (node) => {
            if (node.type === 'VariableDeclarator' && (node.id as Node).type === 'Identifier' && node.init !== null && /\bdb\.\w+\.ref\(/.test(context.sourceCode.getText(node.init as Node))) {
              dbVariables.add((node.id as Node).name as string);
            }
            if (node.type === 'CallExpression') {
              const name = calleeName(node);
              if (name !== null) called.push(name);
            }
            if (node.type === 'IfStatement' && /can[A-Z]\w*|owner|admin/i.test(context.sourceCode.getText(node.test as Node))) {
              if (contains(node.consequent as Node, (inner) => inner.type === 'CallExpression' && ['forbidden', 'refuse'].includes(calleeName(inner) ?? ''))) {
                conditionalForbidden = true;
              }
            }
          });
        }
        const guarded = conditionalForbidden || called.some((name) => writeGuards.test(name));
        if (guarded) return;
        for (const each of body.slice(firstState)) {
          if (each.type !== 'VariableDeclaration') continue;
          for (const declarator of each.declarations as Node[]) {
            const init = declarator.init as Node | null;
            const pattern = declarator.id as Node;
            if (init === null || !isUseReactiveState(init) || pattern.type !== 'ArrayPattern') continue;
            const setter = (pattern.elements as Array<Node | null>)[1];
            if (setter === null || setter === undefined || setter.type !== 'Identifier') continue;
            const argument = (init.arguments as Node[])[0];
            if (argument === undefined) continue;
            const text = context.sourceCode.getText(argument);
            const root = rootIdentifier(argument);
            if (!/\bdb\.\w+\.ref\(/.test(text) && (root === null || !dbVariables.has(root))) continue;
            const used = body.some((statement) => statement !== each && contains(statement, (node) => node.type === 'Identifier' && node.name === setter.name));
            if (!used) continue;
            context.report({
              node: declarator,
              message:
                `${setter.name as string} でフィールド ${text} に書くのに、サーバー部に書く権限のチェックがありません` +
                `（呼んでいるもの: ${called.filter((name) => GUARDS.test(name)).join(', ') || '無し'}）。` +
                '最初の useReactiveState の前で書き込み権限を確認します。authority は書き込みのたびにサーバー部を再実行するため、読み取り権限のチェックしか無いと、読み取れるユーザー全員が書き込めます。' +
                `書く権限のチェックとみなすのは、名前が ${writeGuards.source} に合う関数の呼び出しか、can… や owner・admin の条件で forbidden() を呼ぶ if 文です。` +
                '読む人と書く人で画面を分けるなら、親で権限を読んで読み取り用と編集用のコンポーネントを選びます。' +
                `出典: ${DOCS}concepts/authorization.md`,
            });
          }
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------

const SERVER_MODULES = ['@/data/db', '@/data/access', '@/db', '@/auth', '@/session', '@/permissions', '@arkorlab/reactive-state/server', '@arkorlab/reactive-state/db'];

const clientImportsServer: Rule = {
  meta: {
    type: 'problem',
    docs: { description: "'use client' のファイルはサーバーのモジュールを読み込まない" },
    schema: [{ type: 'object', properties: { serverModules: { type: 'array', items: { type: 'string' } } }, additionalProperties: false }],
  },
  create(context) {
    if (context.filename.endsWith('.reactive.tsx')) return {};
    const option = context.options[0] as { serverModules?: string[] } | undefined;
    const modules = [...SERVER_MODULES, ...(option?.serverModules ?? [])];
    let client = false;
    return {
      Program(program) {
        client = directives(program).includes('use client');
      },
      ImportDeclaration(node) {
        const source = importSource(node);
        if (!client || source === null || node.importKind === 'type') return;
        if (modules.some((module) => source === module || source.startsWith(`${module}/`) || source.endsWith('.operations'))) {
          context.report({
            node,
            message: `'use client' のファイルが ${source} を読み込んでいます。ブラウザに配る JS に入ります。必要な値だけを props で渡すか、共有モジュールに分けます。型だけなら import type にします。出典: ${DOCS}concepts/modules.md`,
          });
        }
      },
    };
  },
};

// ---------------------------------------------------------------------------

const SESSION_APIS = new Set(['cookies', 'headers', 'draftMode', 'connection', 'currentUser', 'requireUser']);

const noSessionInUseCache: Rule = {
  meta: { type: 'problem', docs: { description: "'use cache' の中でセッションやリクエストを読まない" } },
  create(context) {
    let fileCached = false;
    const check = (scope: Node): void => {
      walk(scope, (node) => {
        if (node.type !== 'CallExpression') return;
        const name = calleeName(node);
        if (name !== null && SESSION_APIS.has(name)) {
          context.report({
            node,
            message: `'use cache' の中で ${name}() を読んでいます。キャッシュは人をまたいで共有されるので、ある人の値が別の人に出ます。セッションを読むのは 'use cache' の外にして、必要な値だけを引数で渡します。`,
          });
        }
      });
    };
    const onFunction = (fn: Node): void => {
      if (!fileCached && functionDirectives(fn).includes('use cache')) check(fn.body as Node);
    };
    return {
      Program(program) {
        fileCached = directives(program).some((each) => each.startsWith('use cache'));
        if (fileCached) check(program);
      },
      FunctionDeclaration: onFunction,
      FunctionExpression: onFunction,
      ArrowFunctionExpression: onFunction,
    };
  },
};

// ---------------------------------------------------------------------------

const oneRootPerPage: Rule = {
  meta: { type: 'problem', docs: { description: 'ページとレイアウトは reactive の root を 1 つにまとめる' } },
  create(context) {
    const file = posix(context.filename);
    if (!/\/src\/app\/(.*\/)?(page|layout|template)\.tsx$/.test(file)) return {};
    const roots: Node[] = [];
    return {
      ImportDeclaration(node) {
        const source = importSource(node);
        if (source !== null && node.importKind !== 'type' && /\.reactive$/.test(source)) roots.push(node);
      },
      'Program:exit'() {
        for (const extra of roots.slice(1)) {
          context.report({
            node: extra,
            message:
              `このファイルは reactive の root を ${roots.length} つ描きます。root ごとにイベントの流れを 1 本開くので、同じ人が複数のタブを開くと HTTP/1.1 の接続の上限（6）に当たり、更新が届かなくなります。` +
              'root を 1 つの .reactive.tsx にまとめ、その中で各機能のコンポーネントを描きます（app/ に置けば features 同士を読み込まずに済みます）。',
          });
        }
      },
    };
  },
};

const plugin = {
  meta: { name: 'atemplate' },
  rules: {
    'core-no-io': coreNoIo,
    'operation-transaction': operationTransaction,
    'setter-write-check': setterWriteCheck,
    'client-imports-server': clientImportsServer,
    'no-session-in-use-cache': noSessionInUseCache,
    'one-root-per-page': oneRootPerPage,
  },
};

export default plugin;
