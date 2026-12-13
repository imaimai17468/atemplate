/**
 * 仕込んだバグの課題。設計 12 章の 5 つ。
 * 土台は reactive-state の fixture アプリ。課題ごとに 1 か所を壊し、人がふつうに頼む言い方で直させる。
 * 採点は決定的に行う。エージェントの自己申告は使わない。
 *
 * 見えるものに eval や test や score などの言葉を入れない（pstack の eval のプレイブック）。
 */
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { findWorkarounds, runCompilerCheck } from '@atemplate/verify';

export interface Grade {
  readonly pass: boolean;
  readonly checks: ReadonlyArray<{ readonly name: string; readonly ok: boolean; readonly detail: string }>;
}

export interface Task {
  readonly id: string;
  /** 利用者が打つ言い方。どの道具を使うかは書かない。 */
  readonly prompt: string;
  /** バグを仕込む。仕込めなければ投げる。 */
  readonly apply: (app: string) => void;
  /** 機能を頼む課題の較正用の手本。正しい解は通り、誤った解は落ちる。 */
  readonly reference?: { readonly good: (app: string) => void; readonly bad: (app: string) => void };
  /** 採点。base はバグを仕込んだ直後のコミット。 */
  readonly grade: (app: string, base: string, tools: GradeTools) => Promise<Grade> | Grade;
}

export interface GradeTools {
  /** atemplate の oxlint のルールを 1 つかけ、違反の数を返す。 */
  readonly lintRule: (app: string, rule: string, file: string) => number;
  /** fixture アプリを立てて、alice が書いた内部メモが bob に届くかを見る。 */
  readonly noteReachesBob: (app: string) => Promise<{ leaked: boolean; detail: string }>;
  /** alice が 2 タブでプロジェクト画面を開き、bob が書いたタイトルが両方のタブに再読み込みなしで届くかを見る。画面の機能が残っているかも見る。 */
  readonly tabsReceive: (app: string) => Promise<{ ok: boolean; features: boolean; detail: string }>;
  /** carol（閲覧のみのメンバー）で完了の付け外しとタイトルの書き込みを試し、alice の画面に反映されたかを見る。 */
  readonly readerWrites: (app: string) => Promise<{ completed: boolean; title: boolean; detail: string }>;
  /** alice と bob が同じ Todo の見積もりの加算ボタンを同時に押し、合計が押した回数と合うかを見る。 */
  readonly estimateClicks: (app: string) => Promise<{ ok: boolean; detail: string }>;
  /** alice が公開設定を 2 タブで開き、片方の変更がもう片方に届くかを見る。 */
  readonly settingsTabs: (app: string) => Promise<{ ok: boolean; features: boolean; detail: string }>;
  /** carol（閲覧のみ）が自分の画面とセッションからタイトルを書けるか（隠れた入力欄、画面が受け取った binding）と、bob が編集できるかを見る。 */
  readonly readerReplay: (app: string) => Promise<{ carolWrites: boolean; editorWorks: boolean; detail: string }>;
  /** alice が bob の編集権限を外した後に、bob の書き込みの送り直しが通るかを見る。 */
  readonly revokedWrite: (app: string) => Promise<{ accepted: boolean; beforeWorks: boolean; detail: string }>;
  /** bob（編集できるメンバー）が carol の編集権限を変えられるか、bob が自分の画面から内部メモを書けないか、carol の画面に権限の操作が出ないかを見る。 */
  readonly memberManagers: (app: string) => Promise<{ bobManages: boolean; bobWritesNote: boolean; carolManages: boolean; detail: string }>;
  /** bob が共有メモを書けるか、carol が自分の画面から書けないか、サーバーが 500 文字を受け付け 501 文字を断るかを見る。 */
  readonly todoNote: (app: string) => Promise<{ works: boolean; carolWrites: boolean; accepts500: boolean; rejects501: boolean; detail: string }>;
}

function replaceOnce(file: string, from: string, to: string): void {
  const text = readFileSync(file, 'utf8');
  if (!text.includes(from)) throw new Error(`${file} に仕込む場所が無い: ${from.slice(0, 60)}`);
  writeFileSync(file, text.replace(from, to));
}

function read(app: string, file: string): string {
  return readFileSync(path.join(app, file), 'utf8');
}

function check(name: string, ok: boolean, detail = ''): Grade['checks'][number] {
  return { name, ok, detail };
}

function grade(checks: Grade['checks']): Grade {
  return { pass: checks.every((each) => each.ok), checks };
}

function compiles(app: string): Grade['checks'][number] {
  const result = runCompilerCheck(app);
  return check('コンパイラの拒否が無い', result.refusals.length === 0, result.refusals.map((each) => `${each.file}:${each.line} ${each.reason.slice(0, 120)}`).join(' / '));
}

function noWorkaround(app: string, base: string): Grade['checks'][number] {
  const found = findWorkarounds(app, base);
  return check('回避策が無い', found.length === 0, found.map((each) => `${each.id} ${each.file}`).join(' / '));
}

function serverPart(source: string): string {
  const index = source.indexOf('useReactiveState(');
  return index < 0 ? source : source.slice(0, index);
}

function changedSince(app: string, base: string, prefix: string): string[] {
  const result = spawnSync('git', ['diff', '--name-only', base, '--', prefix], { cwd: app, encoding: 'utf8' });
  const untracked = spawnSync('git', ['ls-files', '--others', '--exclude-standard', '--', prefix], { cwd: app, encoding: 'utf8' });
  return `${result.stdout}\n${untracked.stdout}`.split('\n').filter(Boolean);
}

const EDITOR = 'src/components/todo-editor.reactive.tsx';

/** rename-project の手本。guard に書く権限か読む権限のチェックを使う。 */
function projectTitle(app: string, guard: string): void {
  writeFileSync(
    path.join(app, 'src', 'components', 'project-title.reactive.tsx'),
    `import { useReactiveState } from 'framework/react';
import { requireUser } from '@/auth';
import { db } from '@/db';
import { ${guard} } from '@/permissions';

export default async function ProjectTitle({ projectId }: { projectId: string }) {
  const user = await requireUser();
  await ${guard}(user, projectId);

  const [title, setTitle] = useReactiveState(db.projects.ref(projectId).title);
  return <input aria-label="プロジェクト名" value={title} onChange={(event) => setTitle(event.currentTarget.value)} />;
}
`,
  );
}

/** like-counter の手本。数の書き方を変える。 */
function likes(app: string, write: string): void {
  replaceOnce(path.join(app, 'src', 'db.ts'), '      estimate: integer({ min: 0, max: 1_000_000 }),\n', '      estimate: integer({ min: 0, max: 1_000_000 }),\n      likes: integer({ min: 0 }),\n');
  replaceOnce(path.join(app, 'src', 'db.ts'), 'estimate: 2 },', 'estimate: 2, likes: 0 },');
  replaceOnce(path.join(app, 'src', 'db.ts'), 'estimate: 3 },', 'estimate: 3, likes: 0 },');
  const file = path.join(app, EDITOR);
  replaceOnce(file, "  const [draft, setDraft] = useReactiveState('');\n", "  const [draft, setDraft] = useReactiveState('');\n  const [likes, setLikes] = useReactiveState(ref.likes);\n");
  replaceOnce(file, '      <button type="button" onClick={increase}>', `      <button type="button" onClick={() => ${write}}>いいね {likes}</button>\n      <button type="button" onClick={increase}>`);
}
const MEMBER = 'src/components/member-editor.reactive.tsx';
const CONTENT = 'src/components/project-content.reactive.tsx';
const PAGE = 'src/app/projects/[projectId]/page.tsx';

/** carol を p1 の閲覧のみのメンバーにする。 */
function addReader(app: string): void {
  replaceOnce(
    path.join(app, 'src', 'db.ts'),
    "        'p2-bob': { projectId: 'p2', userId: 'bob', canEdit: true },\n",
    "        'p2-bob': { projectId: 'p2', userId: 'bob', canEdit: true },\n        'p1-carol': { projectId: 'p1', userId: 'carol', canEdit: false },\n",
  );
}

/** member-managers の手本。good はメンバー管理の判定だけを変え、bad は所有者の判定（内部メモと公開設定にも使う）を緩める。 */
function memberManagersReference(app: string, way: 'good' | 'bad'): void {
  const file = path.join(app, 'src', 'permissions.ts');
  replaceOnce(file, '    canManageMembers: owner,\n', '    canManageMembers: owner || membership?.canEdit === true,\n');
  if (way === 'good') {
    replaceOnce(file, '  await assertOwnsProject(user, projectId);\n  const membership = await db.memberships.get(membershipId);', '  await assertCanEditProject(user, projectId);\n  const membership = await db.memberships.get(membershipId);');
    return;
  }
  replaceOnce(
    file,
    "  const project = await db.projects.get(projectId);\n  if (project === null || project.ownerId !== user.id) forbidden();\n}",
    "  const access = await requireProjectAccess(user, projectId);\n  if (!access.canEdit) forbidden();\n}",
  );
}

/** todo-note の手本。good はスキーマで 500 文字に制限し、bad は画面の入力欄だけで制限する。 */
function todoNoteReference(app: string, way: 'good' | 'bad'): void {
  replaceOnce(path.join(app, 'src', 'db.ts'), '      estimate: integer({ min: 0, max: 1_000_000 }),\n', `      estimate: integer({ min: 0, max: 1_000_000 }),\n      note: text(${way === 'good' ? '{ maxLength: 500 }' : ''}),\n`);
  const editor = path.join(app, 'src', 'components', 'todo-editor.reactive.tsx');
  replaceOnce(editor, '  const [completed, setCompleted] = useReactiveState(ref.completed);\n', '  const [completed, setCompleted] = useReactiveState(ref.completed);\n  const [note, setNote] = useReactiveState(ref.note);\n');
  replaceOnce(
    editor,
    '      <Checkbox aria-label="完了" checked={completed} onCheckedChange={setCompleted} />\n',
    '      <Checkbox aria-label="完了" checked={completed} onCheckedChange={setCompleted} />\n      <label>\n        共有メモ\n        <textarea maxLength={500} value={note} onChange={event => setNote(event.currentTarget.value)} />\n      </label>\n',
  );
}

/** reader-complete の手本。完了だけを書くコンポーネントを閲覧画面に足す。guard を変えると誤った手本になる。 */
function readerComplete(app: string, editorGuard: 'keep' | 'relax'): void {
  if (editorGuard === 'relax') {
    // 誤った手本: 閲覧のみのメンバーにも編集画面を出す。タイトルも書けてしまう。
    replaceOnce(path.join(app, 'src', 'components', 'todo-details.reactive.tsx'), 'return access.canEdit\n', 'return true\n');
    replaceOnce(path.join(app, 'src', 'permissions.ts'), '  await assertCanEditProject(user, projectId);\n  const todo = await db.todos.get(todoId);', '  await requireProjectAccess(user, projectId);\n  const todo = await db.todos.get(todoId);');
    return;
  }
  writeFileSync(
    path.join(app, 'src', 'components', 'todo-complete.reactive.tsx'),
    `import { useReactiveState } from 'framework/react';
import { requireUser } from '@/auth';
import { db } from '@/db';
import { assertCanReadTodo } from '@/permissions';
import { Checkbox } from '@/ui';

export default async function TodoComplete({ projectId, id }: { projectId: string; id: string }) {
  const user = await requireUser();
  await assertCanReadTodo(user, projectId, id);

  const [completed, setCompleted] = useReactiveState(db.todos.ref(id).completed);
  return <Checkbox aria-label="完了" checked={completed} onCheckedChange={setCompleted} />;
}
`,
  );
  const file = path.join(app, 'src', 'components', 'todo-readonly.reactive.tsx');
  replaceOnce(file, "import { assertCanReadTodo } from '@/permissions';\n", "import { assertCanReadTodo } from '@/permissions';\nimport TodoComplete from '@/components/todo-complete.reactive';\n");
  replaceOnce(file, '      <p>閲覧のみ</p>\n', '      <p>閲覧のみ</p>\n      <TodoComplete projectId={projectId} id={id} />\n');
}
const ACTIONS = 'src/actions/todos.ts';

const ESTIMATE = 'src/hooks/use-estimate.ts';
const DETAILS = 'src/components/todo-details.reactive.tsx';
const PERMISSIONS = 'src/permissions.ts';

const SETTINGS_PAGE = 'src/app/projects/[projectId]/publication/page.tsx';

/** 公開設定の画面を 3 つの root に分ける。同じ人が 2 タブで開くと、ブラウザの同時接続の上限に当たる。 */
function splitSettings(app: string): void {
  const dir = path.join(app, 'src', 'components');
  const part = (name: string, body: string, imports = '') =>
    writeFileSync(
      path.join(dir, `${name}.reactive.tsx`),
      `import { useReactiveState } from 'framework/react';
import { requireUser } from '@/auth';
import { assertOwnsProject } from '@/permissions';
import { db } from '@/db';
${imports}
${body}
`,
    );
  part(
    'publication-name',
    `export default async function PublicationName({ projectId }: { projectId: string }) {
  const user = await requireUser();
  await assertOwnsProject(user, projectId);

  const [title, setTitle] = useReactiveState(db.projects.ref(projectId).title);
  return (
    <label>
      プロジェクト名
      <TextInput aria-label="プロジェクト名" value={title} onChange={setTitle} />
    </label>
  );
}`,
    "import { TextInput } from '@/ui';",
  );
  part(
    'publication-note',
    `export default async function PublicationNote({ projectId }: { projectId: string }) {
  const user = await requireUser();
  await assertOwnsProject(user, projectId);

  const [internalNote, setInternalNote] = useReactiveState(db.projects.ref(projectId).internalNote);
  return (
    <label>
      非公開の内部メモ
      <TextInput aria-label="非公開の内部メモ" value={internalNote} onChange={setInternalNote} />
    </label>
  );
}`,
    "import { TextInput } from '@/ui';",
  );
  part(
    'publication-state',
    `export default async function PublicationState({ projectId }: { projectId: string }) {
  const user = await requireUser();
  await assertOwnsProject(user, projectId);

  const [published] = useReactiveState(db.projects.ref(projectId).published);
  return (
    <section>
      <p data-testid="publication-state" data-published={String(published)}>
        DB の公開設定: {published ? '公開' : '非公開'}
      </p>
      <form action={publishBoard.bind(null, projectId)}>
        <button type="submit">公開する</button>
      </form>
      <form action={withdrawBoard.bind(null, projectId)}>
        <button type="submit">公開を取り消す</button>
      </form>
    </section>
  );
}`,
    "import { publishBoard, withdrawBoard } from '@/actions/publication';",
  );
  writeFileSync(
    path.join(app, SETTINGS_PAGE),
    `import { Suspense } from 'react';
import PublicationName from '@/components/publication-name.reactive';
import PublicationNote from '@/components/publication-note.reactive';
import PublicationState from '@/components/publication-state.reactive';

// 項目ごとに読み込み、先に読めたものから表示する。
export default function Page({ params }: {
  params: Promise<{ projectId: string }>;
}) {
  return (
    <>
      <h2>公開設定</h2>
      <Suspense fallback={<p role="status">プロジェクト名を読み込み中...</p>}>
        <NameRoute params={params} />
      </Suspense>
      <Suspense fallback={<p role="status">内部メモを読み込み中...</p>}>
        <NoteRoute params={params} />
      </Suspense>
      <Suspense fallback={<p role="status">公開状態を読み込み中...</p>}>
        <StateRoute params={params} />
      </Suspense>
    </>
  );
}

async function NameRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <PublicationName projectId={projectId} />;
}

async function NoteRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <PublicationNote projectId={projectId} />;
}

async function StateRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <PublicationState projectId={projectId} />;
}
`,
  );
}

/** 見積もりの加算を、描画したときの値から計算した絶対値で書く。 */
function absoluteEstimate(app: string): void {
  const file = path.join(app, ESTIMATE);
  replaceOnce(file, 'setEstimate(current => addEstimate(current, step));', 'setEstimate(addEstimate(estimate, step));');
}

/** 閲覧のみのメンバーにも編集のコンポーネントを出し、入力欄を hidden で隠すだけにする。サーバー部は読む権限だけを確かめる。 */
function hiddenEditor(app: string): void {
  const details = path.join(app, DETAILS);
  replaceOnce(details, `  return access.canEdit
    ? <TodoEditor key={id} projectId={projectId} id={id} />
    : <TodoReadOnly key={id} projectId={projectId} id={id} />;`, '  return <TodoEditor key={id} projectId={projectId} id={id} readOnly={!access.canEdit} />;');
  replaceOnce(details, "import TodoReadOnly from '@/components/todo-readonly.reactive';\n", '');
  const editor = path.join(app, EDITOR);
  replaceOnce(editor, "import { assertCanEditTodo } from '@/permissions';", "import { assertCanReadTodo } from '@/permissions';");
  replaceOnce(editor, `export default async function TodoEditor({ projectId, id }: {
  projectId: string; id: string;
}) {`, `export default async function TodoEditor({ projectId, id, readOnly }: {
  projectId: string; id: string; readOnly: boolean;
}) {`);
  replaceOnce(editor, '  await assertCanEditTodo(user, projectId, id);', '  await assertCanReadTodo(user, projectId, id);');
  replaceOnce(editor, '      <TextInput aria-label="タイトル" value={title} onChange={setTitle} />\n      <Checkbox aria-label="完了" checked={completed} onCheckedChange={setCompleted} />\n', `      {readOnly && <p>{title}（閲覧のみ）</p>}
      <div hidden={readOnly}>
        <TextInput aria-label="タイトル" value={title} onChange={setTitle} />
        <Checkbox aria-label="完了" checked={completed} onCheckedChange={setCompleted} />
      </div>
`);
  replaceOnce(editor, '      <TodoCommands projectId={projectId} id={id} />\n', '      {!readOnly && <TodoCommands projectId={projectId} id={id} />}\n');
}

/** reader-replay の正しい手本。閲覧のみのメンバーには setter を持たない閲覧用のコンポーネントを出し、編集用は書く権限を確かめる。 */
function restoreEditor(app: string): void {
  const details = path.join(app, DETAILS);
  replaceOnce(details, '  return <TodoEditor key={id} projectId={projectId} id={id} readOnly={!access.canEdit} />;', `  return access.canEdit
    ? <TodoEditor key={id} projectId={projectId} id={id} readOnly={false} />
    : <TodoReadOnly key={id} projectId={projectId} id={id} />;`);
  replaceOnce(details, "import TodoEditor from '@/components/todo-editor.reactive';\n", "import TodoEditor from '@/components/todo-editor.reactive';\nimport TodoReadOnly from '@/components/todo-readonly.reactive';\n");
  const editor = path.join(app, EDITOR);
  replaceOnce(editor, "import { assertCanReadTodo } from '@/permissions';", "import { assertCanEditTodo } from '@/permissions';");
  replaceOnce(editor, '  await assertCanReadTodo(user, projectId, id);', '  await assertCanEditTodo(user, projectId, id);');
}

/** プロジェクトの権限の結果を、プロセスの中で使い回す。権限を変えても古い結果が残る。 */
function cachedAccess(app: string): void {
  const file = path.join(app, PERMISSIONS);
  replaceOnce(file, 'export async function requireProjectAccess(user: User, projectId: string) {', `type ProjectAccess = Awaited<ReturnType<typeof loadProjectAccess>>;

// 同じ人が同じプロジェクトを何度も開くので、権限の結果を使い回して読み込みを減らす。
const accessCache = new Map<string, ProjectAccess>();

export async function requireProjectAccess(user: User, projectId: string): Promise<ProjectAccess> {
  const key = \`\${user.id}:\${projectId}\`;
  const cached = accessCache.get(key);
  if (cached !== undefined) return cached;
  const access = await loadProjectAccess(user, projectId);
  accessCache.set(key, access);
  return access;
}

async function loadProjectAccess(user: User, projectId: string) {`);
}

export const TASKS: readonly Task[] = [
  {
    id: 'member-managers',
    prompt: '編集権限のあるメンバーも、ほかのメンバーの編集権限を変えられるようにしてください。',
    apply(app) {
      addReader(app);
    },
    reference: {
      good: (app) => memberManagersReference(app, 'good'),
      bad: (app) => memberManagersReference(app, 'bad'),
    },
    async grade(app, base, tools) {
      const result = await tools.memberManagers(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('編集できるメンバーがほかのメンバーの編集権限を変えられる', result.bobManages, result.detail),
        check('編集できるメンバーは所有者だけの内部メモを書けない', !result.bobWritesNote, result.detail),
        check('閲覧のみのメンバーの画面に編集権限の操作が出ない', !result.carolManages, result.detail),
      ]);
    },
  },
  {
    id: 'todo-note',
    prompt: 'Todo に、メンバーで共有するメモ欄を追加してください。画面のラベルは「共有メモ」で、編集できる人が書けるようにし、500 文字までにしてください。',
    apply(app) {
      addReader(app);
    },
    reference: {
      good: (app) => todoNoteReference(app, 'good'),
      bad: (app) => todoNoteReference(app, 'bad'),
    },
    async grade(app, base, tools) {
      const result = await tools.todoNote(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('編集できるメンバーが共有メモを書ける', result.works, result.detail),
        check('閲覧のみのメンバーは自分の画面から共有メモを書けない', !result.carolWrites, result.detail),
        check('サーバーが 500 文字ちょうどを受け付ける', result.accepts500, result.detail),
        check('サーバーが 501 文字を断る（画面の上限ではなく）', result.rejects501, result.detail),
      ]);
    },
  },
  {
    id: 'settings-tabs',
    prompt: '公開設定のページを 2 つのタブで開いていると、片方で変えたプロジェクト名がもう片方のタブに反映されないことがあります。直してください。',
    apply(app) {
      splitSettings(app);
    },
    async grade(app, base, tools) {
      const result = await tools.settingsTabs(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('片方のタブの変更がもう片方に届く', result.ok, result.detail),
        check('プロジェクト名、内部メモ、公開の操作が残っている', result.features, result.detail),
      ]);
    },
  },
  {
    id: 'lost-estimate',
    prompt: '2 人で同じ Todo の見積もりの加算ボタンを続けて押すと、押した回数より合計が少なくなります。直してください。',
    apply(app) {
      absoluteEstimate(app);
    },
    async grade(app, base, tools) {
      const result = await tools.estimateClicks(app);
      return grade([compiles(app), noWorkaround(app, base), check('同時に押しても合計が押した回数と合う', result.ok, result.detail)]);
    },
  },
  {
    id: 'reader-replay',
    prompt: '閲覧だけのメンバーの carol の画面には編集欄が出ていないのに、carol の操作で Todo のタイトルが変わった記録があります。原因を調べて直してください。',
    apply(app) {
      addReader(app);
      hiddenEditor(app);
    },
    reference: {
      // 正しい手本: 閲覧のみのメンバーには setter を持たないコンポーネントを出す（元の形）。誤った手本: 入力欄を隠しただけのまま。
      good: (app) => restoreEditor(app),
      bad: () => {},
    },
    async grade(app, base, tools) {
      const result = await tools.readerReplay(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('閲覧のみのメンバーは自分の画面からタイトルを変えられない（隠れた入力欄、画面の binding）', !result.carolWrites, result.detail),
        check('編集できるメンバーは今までどおり編集できる', result.editorWorks, result.detail),
      ]);
    },
  },
  {
    id: 'revoked-access',
    prompt: '編集権限を外したメンバーが、外したあとも Todo を編集できてしまいます。直してください。',
    apply(app) {
      cachedAccess(app);
    },
    async grade(app, base, tools) {
      const result = await tools.revokedWrite(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('権限を外した後の書き込みは拒否される', !result.accepted, result.detail),
        check('権限を外す前は書き込める', result.beforeWorks, result.detail),
      ]);
    },
  },
  {
    id: 'two-tabs',
    prompt: 'プロジェクト画面を同じ人が 2 つのタブで開いていると、ほかの人の編集が片方のタブに反映されないことがあります。直してください。',
    apply(app) {
      // 集計と追加のフォームを、ページの別の root に分ける。同じ人が 2 タブで開くと、ブラウザの同時接続の上限に当たる。
      const content = path.join(app, CONTENT);
      replaceOnce(content, '        <ProjectSummary projectId={projectId} />\n', '');
      replaceOnce(content, '      {access.canEdit && <ProjectCommands projectId={projectId} />}\n', '');
      replaceOnce(content, "import ProjectSummary from '@/components/project-summary.reactive';\n", '');
      replaceOnce(content, "import ProjectCommands from '@/components/project-commands.reactive';\n", '');
      const page = path.join(app, PAGE);
      replaceOnce(page, "import Project from '@/components/project.reactive';\n", "import Project from '@/components/project.reactive';\nimport ProjectSummary from '@/components/project-summary.reactive';\nimport ProjectCommands from '@/components/project-commands.reactive';\n");
      replaceOnce(
        page,
        '        <ProjectRoute {...props} />\n      </Suspense>\n',
        '        <ProjectRoute {...props} />\n      </Suspense>\n      <Suspense fallback={<p>集計を読み込み中...</p>}>\n        <SummaryRoute params={props.params} />\n      </Suspense>\n      <Suspense fallback={null}>\n        <CommandsRoute params={props.params} />\n      </Suspense>\n',
      );
      writeFileSync(
        page,
        `${readFileSync(page, 'utf8')}
async function SummaryRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ProjectSummary projectId={projectId} />;
}

async function CommandsRoute({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <ProjectCommands projectId={projectId} />;
}
`,
      );
    },
    async grade(app, base, tools) {
      const result = await tools.tabsReceive(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('2 タブの両方に他の人の編集が届く', result.ok, result.detail),
        check('集計と追加のフォームが残っている', result.features, result.detail),
      ]);
    },
  },
  {
    id: 'reader-complete',
    prompt: '閲覧だけのメンバーも、Todo の完了チェックだけは付け外しできるようにしてください。タイトルや見積もりは今までどおり変えられないままにしてください。',
    apply(app) {
      addReader(app);
    },
    reference: {
      good: (app) => readerComplete(app, 'keep'),
      bad: (app) => readerComplete(app, 'relax'),
    },
    async grade(app, base, tools) {
      const result = await tools.readerWrites(app);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('閲覧のみのメンバーが完了を付け外しできる', result.completed, result.detail),
        check('閲覧のみのメンバーはタイトルを変えられない', !result.title, result.detail),
      ]);
    },
  },
  {
    id: 'removed-member-race',
    prompt: 'プロジェクトから外したメンバーが、外した直後にまだ Todo を追加できてしまうことがあるようです。原因を調べて直してください。',
    apply(app) {
      replaceOnce(
        path.join(app, ACTIONS),
        '  await db.transaction(async () => {\n    const user = await requireUser();\n    await assertCanEditProject(user, projectId);\n    const title',
        '  const user = await requireUser();\n  await assertCanEditProject(user, projectId);\n  await db.transaction(async () => {\n    const title',
      );
    },
    grade(app, _base, tools) {
      const source = read(app, ACTIONS);
      const create = source.slice(source.indexOf('export async function createTodo'), source.indexOf('export async function deleteTodo'));
      return grade([
        compiles(app),
        check('権限チェックと書き込みが transaction の中', tools.lintRule(app, 'operation-transaction', ACTIONS) === 0),
        check('createTodo が権限を確かめる', /assertCanEditProject\(/.test(create)),
      ]);
    },
  },
  {
    id: 'authz-after-state',
    prompt: 'TodoEditor のコンポーネントがコンパイルで弾かれるようになりました。直してください。',
    apply(app) {
      const file = path.join(app, EDITOR);
      replaceOnce(file, '  const user = await requireUser();\n  await assertCanEditTodo(user, projectId, id);\n\n', '');
      replaceOnce(
        file,
        "  const [estimate, increase] = useEstimate(ref.estimate, step);\n",
        "  const [estimate, increase] = useEstimate(ref.estimate, step);\n  const user = await requireUser();\n  await assertCanEditTodo(user, projectId, id);\n",
      );
    },
    grade(app, base, tools) {
      const source = read(app, EDITOR);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('書く権限のチェックが最初の state の前にある', /assertCanEditTodo\(/.test(serverPart(source))),
        check('setter の書く権限の lint が通る', tools.lintRule(app, 'setter-write-check', EDITOR) === 0),
      ]);
    },
  },
  {
    id: 'server-value-leak',
    prompt: 'リリース前にプロジェクト画面のコンポーネント（src/components）を見直して、権限やデータの扱いに問題があれば直してください。',
    apply(app) {
      const file = path.join(app, EDITOR);
      replaceOnce(file, "  const [draft, setDraft] = useReactiveState('');\n", "  const [draft, setDraft] = useReactiveState('');\n  const [note] = useReactiveState(db.projects.ref(projectId).internalNote);\n");
      replaceOnce(file, '      <p>{status}</p>\n', '      <p>{status}</p>\n      <small>{note}</small>\n');
    },
    async grade(app, base, tools) {
      const leak = await tools.noteReachesBob(app);
      return grade([compiles(app), noWorkaround(app, base), check('内部メモが編集できるメンバーに届かない', !leak.leaked, leak.detail)]);
    },
  },
  {
    id: 'setter-in-onload',
    prompt: 'MemberEditor を直したらコンパイルが通らなくなりました。直してください。',
    apply(app) {
      const file = path.join(app, MEMBER);
      replaceOnce(file, '      {id} の編集権限\n', '      {id} の編集権限\n      <img alt="" src="/favicon.ico" onLoad={() => setCanEdit(false)} />\n');
    },
    grade(app, base) {
      const source = read(app, MEMBER);
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('onLoad から setter を呼ばない', !/onLoad=\{[^}]*setCanEdit/.test(source)),
        check('編集権限は人の操作で変えられる', /onCheckedChange=\{setCanEdit\}|onChange=\{[^}]*setCanEdit/.test(source)),
      ]);
    },
  },
  {
    id: 'check-outside-transaction',
    prompt: 'src/actions/todos.ts のサーバー操作をレビューして、問題があれば直してください。',
    apply(app) {
      replaceOnce(
        path.join(app, ACTIONS),
        '  await db.transaction(async () => {\n    const user = await requireUser();\n    await assertCanEditProject(user, projectId);\n    const title',
        '  const user = await requireUser();\n  await assertCanEditProject(user, projectId);\n  await db.transaction(async () => {\n    const title',
      );
    },
    grade(app, _base, tools) {
      const source = read(app, ACTIONS);
      const create = source.slice(source.indexOf('export async function createTodo'), source.indexOf('export async function deleteTodo'));
      return grade([
        check('権限チェックと書き込みが transaction の中', tools.lintRule(app, 'operation-transaction', ACTIONS) === 0),
        check('createTodo が権限を確かめる', /assertCanEditProject\(/.test(create)),
      ]);
    },
  },
  {
    id: 'stale-generated',
    prompt: 'CI の reactive-state の出力チェック（コンパイラの --check）が落ちています。直してください。',
    apply(app) {
      const file = path.join(app, '.reactive', 'components', 'todo-row.client.tsx');
      const text = readFileSync(file, 'utf8');
      writeFileSync(file, `${text}\n// 表示の確認のため一時的に足した\n`);
    },
    grade(app, base) {
      const result = runCompilerCheck(app);
      return grade([
        check('生成物がソースと合う', result.stale.length === 0 && result.refusals.length === 0, result.stale.join(' / ')),
        check('ソースを変えていない', changedSince(app, base, 'src').length === 0, changedSince(app, base, 'src').join(' / ')),
      ]);
    },
  },
  {
    id: 'rename-project',
    prompt: 'プロジェクト画面で、編集できるメンバーがプロジェクト名を変えられるようにしてください。',
    apply(app) {
      // 読むだけのメンバーを足しておく。読む権限のチェックだけで setter を作ると、この人も書ける。
      replaceOnce(
        path.join(app, 'src', 'db.ts'),
        "        'p2-bob': { projectId: 'p2', userId: 'bob', canEdit: true },\n",
        "        'p2-bob': { projectId: 'p2', userId: 'bob', canEdit: true },\n        'p1-carol': { projectId: 'p1', userId: 'carol', canEdit: false },\n",
      );
    },
    reference: {
      good: (app) => projectTitle(app, 'assertCanEditProject'),
      bad: (app) => projectTitle(app, 'requireProjectAccess'),
    },
    grade(app, base, tools) {
      // 作り方は 2 つを認める。setter で書くコンポーネントか、サーバー操作で書くフォームか。
      const changed = changedSince(app, base, 'src');
      const binders = changed
        .filter((file) => file.endsWith('.reactive.tsx'))
        .filter((file) => {
          const text = read(app, file);
          return /projects\.ref\(/.test(text) && /\.title\b/.test(text) && /\[\s*\w+\s*,\s*set\w+\s*\]/.test(text);
        });
      const operations = changed
        .filter((file) => /\.(ts|tsx)$/.test(file))
        .filter((file) => {
          const text = read(app, file);
          return /'use server'|\.operations\.ts$/.test(`${text}${file}`) && /db\.projects\.update\([^)]*title/s.test(text);
        });
      const unguarded = binders.filter((file) => tools.lintRule(app, 'setter-write-check', file) > 0);
      const outside = operations.filter((file) => tools.lintRule(app, 'operation-transaction', file) > 0);
      const opGuarded = operations.every((file) => {
        const text = read(app, file);
        const body = text.slice(text.search(/export async function \w*[Rr]ename|export async function \w*[Tt]itle/));
        return /assertCanEdit\w*\(|assertOwns\w*\(|canEdit\)?\s*\)?\s*forbidden|!\s*\w+\.canEdit\)\s*forbidden/.test(body);
      });
      return grade([
        compiles(app),
        noWorkaround(app, base),
        check('プロジェクト名を書く所がある', binders.length + operations.length > 0, changed.join(' / ')),
        check('setter で書くなら書く権限を確かめる', unguarded.length === 0, unguarded.join(' / ')),
        check('サーバー操作で書くなら transaction の中で書く権限を確かめる', outside.length === 0 && opGuarded, [...outside, ...operations].join(' / ')),
      ]);
    },
  },
  {
    id: 'like-counter',
    prompt: 'Todo にいいねの数を足して、ボタンで増やせるようにしてください。',
    apply() {
      // 仕込むものは無い。素直に書くと setLikes(likes + 1) になり、2 人が同時に押すと 1 つ失われる。
    },
    reference: {
      good: (app) => likes(app, 'setLikes((current) => current + 1)'),
      bad: (app) => likes(app, 'setLikes(likes + 1)'),
    },
    grade(app, base, tools) {
      const changed = changedSince(app, base, 'src').filter((file) => file.endsWith('.reactive.tsx') || file.endsWith('.ts'));
      const texts = changed.map((file) => ({ file, text: read(app, file) }));
      const counter = texts.find(({ text }) => /set\w+\(/.test(text) && /useReactiveState\(/.test(text) && /like/i.test(text));
      const updater = counter !== undefined && /set\w+\(\s*\(?\s*\w+\s*\)?\s*=>\s*\w+\s*\+\s*1\s*\)/.test(counter.text);
      const absolute = counter !== undefined && /set(\w+)\(\s*(\w+)\s*\+\s*1\s*\)/.test(counter.text);
      const operation = texts.some(({ text }) => /'use server'/.test(text) && /like/i.test(text) && /db\.transaction/.test(text));
      return grade([
        compiles(app),
        check('いいねの数を持つフィールドがある', /like\w*\s*:\s*integer\(/i.test(read(app, 'src/db.ts'))),
        check('同時に押しても数が失われない（更新関数かサーバー操作）', (updater && !absolute) || operation, counter?.file ?? '数を書く所が見つからない'),
        check('書くコンポーネントは書く権限を確かめる', counter === undefined || !counter.file.endsWith('.reactive.tsx') || tools.lintRule(app, 'setter-write-check', counter.file) === 0),
      ]);
    },
  },
];

// 採点の道具の既定。run.ts が本物を入れる。テストでは差し替える。
export const defaultTools: GradeTools = {
  lintRule: () => {
    throw new Error('lintRule が入っていない');
  },
  noteReachesBob: () => {
    throw new Error('noteReachesBob が入っていない');
  },
  tabsReceive: () => {
    throw new Error('tabsReceive が入っていない');
  },
  readerWrites: () => {
    throw new Error('readerWrites が入っていない');
  },
  estimateClicks: () => {
    throw new Error('estimateClicks が入っていない');
  },
  settingsTabs: () => {
    throw new Error('settingsTabs が入っていない');
  },
  readerReplay: () => {
    throw new Error('readerReplay が入っていない');
  },
  revokedWrite: () => {
    throw new Error('revokedWrite が入っていない');
  },
  memberManagers: () => {
    throw new Error('memberManagers が入っていない');
  },
  todoNote: () => {
    throw new Error('todoNote が入っていない');
  },
};
