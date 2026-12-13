---
name: atemplate-formal
description: reactive-state と Upwind の 5 つの約束を TLA+ と本物のコンパイラで検証する。約束は楽観的更新の収束と権限の取り消しと ROW_CHANGED の再試行とデプロイとロールバックとコンパイラ。アプリの権限チェックと domain の権限の関数からアプリ用のモデルも作る。/atemplate-formal と呼ばれたときに使う。被覆の記録にあるコードや .reactive.tsx の権限チェックや domain/authz.ts を変えたときにも使う。
disable-model-invocation: true
---

# atemplate formal

検査のコードのフォルダを `<formal>` と書きます。create-atemplate で作ったアプリでは `atemplate/vendor/atemplate/formal/`（`pnpm install` が配置します）、atemplate のリポジトリでは最上位の `formal/` です。検査はすべて `<formal>/run.ts` から実行します。`<formal>/test/` と、下の「実行方法」の `formal/` で始まるコマンドは、atemplate のリポジトリのルートで使います。

pstack の create-formal-verification-skill と maintain-formal-verification-skill に沿って作りました。考え方はそちらに従います。ここには何をどう検証するかだけを書きます。

## 検証する約束

| 約束 | 検査 | 性質 |
| -- | -- | -- |
| 同時に書いても最後は全タブがサーバーと同じ値になる | `<formal>/models/OptimisticConvergence.tla` | `Converged` `NothingLeftPending` |
| 外された人には以降データが届かず書き込みも通らない | `<formal>/models/Revocation.tla` | `NoDataAfterRemoval` `NoWriteAfterRemoval` |
| ROW_CHANGED の 3 回の再試行で二重に反映されず黙って失われない | `<formal>/models/RowChangedRetry.tla` | `NoDoubleApply` `NoSilentLoss` `NoLostUpdate` |
| 新旧のバージョンの部品が 1 つのリクエストに混ざらない | `<formal>/models/DeployRollback.tla` | `OneDeploymentPerRequest` |
| サーバーの値に依存する式がブラウザ側に残らない | 本物のコンパイラを fast-check で検証する | `CompilerNoServerValues` |
| 外されたメンバーは書けない (アプリごと) | 生成したモデル `AppPermissions` | `WritesFollowRule` `RemovedMemberCannotWrite` `OwnerOnlyWrites` `DomainMatchesTable` |

性質が破れたときの害を一文ずつ書きます。

- `Converged`: 静まった後もタブごとに違う値が出る。利用者は違う値を見て上書きし合う。
- `NothingLeftPending`: 確定した書き込みが画面に重なったまま残る。apply の +1 が二重に見える。
- `NoDataAfterRemoval`: 外された人に新しいデータが届く。見せてはいけない内容が漏れる。
- `NoWriteAfterRemoval`: 外された人の書き込みが入る。権限の無い変更が残る。
- `NoDoubleApply`: 1 回の apply が 2 回入る。+1 のボタンが 2 を加算する。
- `NoSilentLoss`: 保存されたと見せた書き込みが入っていない。利用者の変更が知らないうちに消える。
- `NoLostUpdate`: ほかの書き手の変更を上書きする。その変更が消える。
- `OneDeploymentPerRequest`: 新旧の部品が混ざる。シェルと続きが合わない画面ができる。古いページの書き込みが別の build に入る。
- `CompilerNoServerValues`: サーバー部の値がブラウザ向けの JS に残る。権限で隠した値が配布される。
- `WritesFollowRule`: 期待が許さない書き込みが通る。読むだけのメンバーや編集権限を外されたメンバーが書ける。
- `RemovedMemberCannotWrite`: 範囲の持ち主でもメンバーでもない人の書き込みが通る。外されたメンバーや部外者が書ける。
- `OwnerOnlyWrites`: 持ち主だけができる書き込み (非公開のメモやメンバーの権限) をほかの人が通す。
- `DomainMatchesTable`: domain の権限の関数が役割の表と違う判断を返す。画面やサーバー操作がその関数を使うと違う人に見せるか書かせる。

## いつ使うか

次のどれかに当てはまる変更をしたら完了の前に実行します。

- 下の「被覆の記録」にあるファイルや関数を変えた。reactive-state か Upwind のバージョンを上げた。
- アプリの `.reactive.tsx` のサーバー部か setter を変えた。権限ヘルパーのモジュールか `db.ts` を変えた。
- create-atemplate のアプリの `domain/` の権限の関数か `features/*/*.authz.ts` か `data/access.ts` か `'use server'` のサーバー操作を変えた。
- `formal/` の下を変えた。

## 実行方法

```sh
npm ci --prefix formal --no-audit --no-fund   # 最初の 1 回
npm test --prefix formal                      # runner と生成器の単体テスト
node formal/run.ts                            # すべての検査 (1 分ほど)
node formal/run.ts --only RowChangedRetry     # 名前で絞る
node formal/run.ts --list                     # 一覧と期待
```

最初の実行で次を用意します。どれもリポジトリの外に配置します。配置先は `ATEMPLATE_FORMAL_CACHE` か `~/.cache/atemplate-formal` です。

- Java: PATH の java が 11 以上ならそれを使います。無ければ `mise install java@temurin-21` を実行します。
- `tla2tools.jar` v1.7.4: sha256 `936a2620…0e88` を確認します。一致しなければ停止します。
- reactive-state 68a038d: アプリ用のモデルとコンパイラの検査に使います。固定したコミットを取得して `npx -y pnpm@12.16.1 install --frozen-lockfile` を実行します。手元の checkout は `--reactive-state <dir>` か `ATEMPLATE_REACTIVE_STATE` で渡せます。

既定の `node formal/run.ts` は create-atemplate のテンプレート (`template/src`) と reactive-state の fixture の両方をアプリ用のモデルで検証します。テンプレートの期待は `<formal>/app/template.expect.json` です。

アプリを検証するときはアプリの `src` と期待の表を渡します。

```sh
node formal/run.ts --app <アプリの src> --expect <アプリの expect.json>
```

create-atemplate で作成したアプリでは期待をアプリの `.atemplate/formal.expect.json` に置きます。`.atemplate/verify.json` の隣です。create-atemplate はテンプレートの期待を生成します。表やメンバーの持ち方を変えたらそれに合わせて修正します。アプリのルートで次を実行します。

```sh
pnpm atemplate verify formal
```

このコマンドは `atemplate/vendor/atemplate/formal/run.ts` を `--app src --expect .atemplate/formal.expect.json --only AppPermissions` で実行します。初回は依存を `npm ci` でインストールします。Java 11 以上が必要です。PATH に無ければ mise で用意します。アプリの CI（`.github/workflows/atemplate.yml`）も同じコマンドを実行します。

`--app` を渡すとテンプレートと fixture とコンパイラの検査は実行しません。`--only AppPermissions` を付けると手で書いた TLA+ のモデルも実行しません。これらはアプリに依存せず、atemplate のリポジトリの CI が固定したバージョンに対して検査しています。手で書いたモデルも実行するときは `node atemplate/vendor/atemplate/formal/run.ts --app src --expect .atemplate/formal.expect.json` を実行します。

## 結果の読み方

1 行が 1 つの検査です。`ok` は期待どおりです。`違う` は期待と違います。最後の行に数が出ます。違うものが 1 つでもあれば終了コードは 1 です。

期待は 4 種類です。cfg の先頭の `\* atemplate-formal:` の行に書いてあります。

| 種類 | 意味 | 期待 |
| -- | -- | -- |
| `pass` | 本来の設計 | 通る |
| `broken` | コードを 1 か所壊した変種 (例: 受領の確認を外す) | 名前の付いた性質が破れる |
| `finding` | 今の設計で破れると分かっている性質 | 破れる。修正されたら `違う` になる |
| `reach` | 重要な経路に到達することの確認 | 破れる。到達しなければモデルが意図した経路を通っていない |

期待と違った検査 (`--app` で破れたときを含む) は、反例を含む TLC の出力を一時ディレクトリの `out.txt` に残してパスを出力します。期待どおりの検査は、破れるはずの検査が破れたときも一時ディレクトリを消します。`finding` や `reach` の反例を読みたいときは `--keep` で再実行します。TLC の結果は pstack の `/statechart` スキルで読みます。反例を最短の手順として文章にします。通った検査は状態の移り方を図にできます。

## 失敗を読む

`違う` が出たらどちらなのかを決めるまで修正しません。

1. 反例の手順を 1 つずつ被覆の記録にある関数に当てはめます。たとえば `WriteRow` は `row-writes.ts` の `applied()` の中の `row.write(field, value, current)` です。
2. コードで起こらない手順があればモデルの誤りです。モデルを修正して何が違ったかを書きます。コードが変わったのにモデルが追いついていないときはずれです。下の「修正方法」に進みます。
3. すべての手順がコードで起こるならバグです。性質やモデルを弱めて通してはいけません。反例をコードの言葉で書きます。害を一文で書きます。アプリのコードのバグなら修正する前にオペレーターに伝えます。reactive-state か Upwind のバグなら手順付きのバグ報告の下書きを作ります。報告にはバージョン (コミット) と反例の手順と再現の手順と害を書きます。
4. `pass` だった検査が通らないなら変更でずれたかバグが入ったかです。`finding` が通るようになったなら上流が修正した可能性があります。修正した変更を読んでから cfg を `pass` に移します。

`TLC が誤りで止まった` は構文か設定かツールの問題です。性質の判定ではありません。`out.txt` の最初の Error を読みます。

## 修正方法

コードの約束を意図して変えたときとコードの形が変わったときに修正します。

- コードで 1 つの不可分な手順はモデルでも 1 つの action にします。手順が増えたら action を分けます。
- 性質を変えるのは約束そのものが意図して変わったときだけです。変更の根拠 (コミットか文書かテスト) を書きます。
- 新しい性質には壊した変種の cfg を必ず追加します。`npm test` がこれを確認します。違反を期待する cfg にはその性質だけを `INVARIANT` に書きます。
- 生成器は訳せない形に出会うとファイルと行を添えて停止します。推測では訳しません。訳せる形を増やすときは `<formal>/src/app-model/translate.ts` に追加します。`<formal>/test/app-model.test.ts` に訳す例と拒否する例を追加します。下の「訳せる TypeScript」も修正します。アプリのソースを読むのは `<formal>/src/app-model/extract.ts` だけです。別の読み方はそこに追加します。
- fixture やテンプレートや reactive-state の文が変わると壊し方が適用できず `違う` になります。壊し方を今のコードに合わせます。壊し方は `<formal>/src/app-model/fixture-variants.ts` と `<formal>/src/app-model/template-variants.ts` と `<formal>/src/compiler/property.ts` の `brokenCompilerCopy` にあります。テンプレートの壊し方が適用できることは `npm test` も確認します。
- 修正した後で壊した変種が今も破れることを確認します。通るだけの検査は何も証明しません。

## アプリ用のモデル

`<formal>/src/app-model/generate.ts` はアプリの次のものを読みます。アプリのソースを読むのは `<formal>/src/app-model/extract.ts` だけです。

- `db.ts` の `database()`: 表とフィールドの型と seed の行です。seed がモデルの最初の状態になります。
- `*.reactive.tsx`: 最初の `useReactiveState` かフックの呼び出しの前までをサーバー部として訳します。setter を使う `useReactiveState(ref.field)` を書き込みとして数えます。`FieldRef` の引数を setter 付きで束ねるカスタムフック (例: `useEstimate`) の呼び出しも書き込みとして数えます。
- 関数: サーバー部が呼ぶ関数を import からたどります。`@/` と相対パスの import だけをたどります。async の関数 (権限ヘルパーや `loadProjectContext`) は `forbidden()` で拒否する演算子 `H_` に訳します。async でない関数 (domain の純粋関数) は値を返す演算子 `F_` に訳します。呼ぶ側の引数の型ごとに訳します。
- `'use server'` で始まるファイル: 役割の表の期待のときだけ読みます。export された async 関数をサーバー操作とみなします。本体の文の `await db.<表>.insert/update/delete(...)` と、1 文だけを持つ `for (const x of 行) { await db.<表>.update/delete(...) }` と、`await Promise.all(行.map((x) => db.<表>.update/delete(...)))` と、`await Promise.all([書き込み, ...])` を書き込みとして数えます。最後の文は書き込みにします。書き込みごとに、それより前の書き込みでない文を権限の確認として訳します。for と map の書き込みは、確認の後で読んだ行のどれにも書く書き込みになります。`await db.transaction(async () => { ... })` の 1 文で包んであればその中を読みます。

モデルの環境はサーバー部が読む表の行を消します。条件で読む真偽値も切り替えます。これでメンバーを外すことと編集権限を外すことを表します。書き込みはどの利用者がどの props で書いても扱います。authority の再生と同じくサーバー部が今の状態で通れば書き込みが通ります。

### 訳せる TypeScript

訳せる形はこれだけです。推測では訳しません。権限の判定に使わない値は訳さなくてかまいません。訳せない式で作った `const` の値は、権限の判定 (`forbidden()` の条件、`return`、関数の引数、書き込む行や範囲) に使われたときにだけ `UnsupportedError` で停止します。メッセージには使った場所と元の式のファイルと行と形の名前 (TypeScript の `SyntaxKind`) が入ります。権限の判定に使う値は、下の訳せる式で作るかサーバー操作の引数で受け取ります。

async の関数とサーバー部で訳す文:

- `const x = await requireUser()`
- `const x = await 関数(...)` と `await 関数(...)`
- `const x = db.<表>.ref(id)` と `const x = 式`
- `const [x] = await db.<表>.findMany(...)`
- `const [a, b] = await Promise.all([...])` と `await Promise.all([...])`。要素は順に待つのと同じに訳します。名前で受けない要素も権限の確認として訳します。要素は配列の literal で書きます
- `純粋関数(...)` の文
- `if (条件) forbidden()` と `if (条件) return 式` と `return 式`
- `if (条件) throw new X(...)` (`forbidden()` でない throw)。入力の検査とみなします。条件の訳せる部分 (`||` の項) だけで拒否します。訳せない部分では throw しないとみなし、生成器の出力とモデルの頭に「対象外」として書きます。書き込みが通る道が増えるだけなので、権限の誤りを見落としません。

純粋関数で訳す文:

- `const x = 式` と `純粋関数(...)` の文
- then の枝で必ず return か throw する `if` とその `else`
- `return 式`
- `throw` と `if (条件) throw` と `forbidden()`。値 `Thrown` になり、呼ぶ側の文が拒否します。throw の条件の訳せない部分は入力の検査と同じく対象外にします

throw しうる純粋関数は文の頭 (`const x = f(...)`、`f(...);`、`return f(...)`) でだけ呼べます。式の中で呼ぶと停止します。

訳す式:

- 名前と文字列と数と真偽値と `null` と `undefined`
- `!` `&&` `||` `??` `===` `!==` `==` `!=` と三項演算子
- 数どうしの `<` `<=` `>` `>=` `+` `-`。数は数の literal と integer のフィールドと `.length`
- findMany の答えと配列の literal の `.length`。モデルの行は seed より増えないので、seed の行の数を超える上限は試されません。上限を確かめるなら seed の行を上限まで置きます
- 配列の literal (最上位の `const` を含む) と、その `find((x) => 式)` `some((x) => 式)` `includes(値)`
- `a.b` と `a?.b` と `[0]` とオブジェクトの literal
- 純粋関数の呼び出し
- `await db.<表>.get(id)` と `await db.<表>.findMany({ where })`

拒否する形の例: `switch` `while` `try`。書き込みの for 以外の `for`。`await` の無い `map` や `forEach` の中の書き込み。for と map の中の insert。`let` と `var`。アロー関数や値として export した関数。再帰。既定値や残りの引数。オブジェクトの分割代入。`[0]` 以外の添字。文字列の `.length` と文字列の大小の比べ。式の中の `await` 付きの関数の呼び出し。

関数の引数の型は書かれた注釈ではなく呼ぶ側の値から決めます。User は `id` だけを持つ値です。

### 期待の書き方

期待 (`expect.json`) はアプリごとに書きます。書き方は 2 つです。

ヘルパーの期待は表ごとに書き込みに必要なはずの権限ヘルパーを名前で指します。fixture の例は `<formal>/app/next-project-todo.expect.json` です。

役割の表の期待は持ち主 (`owner`) と書けるメンバー (`editor`) と読むだけのメンバー (`reader`) とそれ以外 (`none`) ができることを書きます。create-atemplate のテンプレートの例は `<formal>/app/template.expect.json` です。

メンバーの役割を真偽値で持つときは `scope.member.flag` を書き、役割は上の 4 つにします。役割の名前を文字列のフィールド (例: `admin` `editor` `viewer`) で持つときは `scope.member.role` にそのフィールドを書き、`roles` には `owner` と `none` とフィールドの値になる役割をすべて書きます。モデルはメンバーの役割がその値のどれにでも変わる状態を調べます。範囲の根の表 (`scope.owner` の表) への insert は、新しい行の持ち主のフィールドが書いた人であることを確かめます。

| 項目 | 意味 |
| -- | -- |
| `database` | `db.ts` (src からのパス) |
| `outsider` | どの表にも出てこない利用者の名前。テンプレートでは `.atemplate/verify.json` に合わせて carol |
| `scope.owner` | 範囲の持ち主を持つ表とフィールド |
| `scope.member` | メンバーの表と利用者のフィールドと範囲のフィールド。役割の表では `flag` (真なら editor) か `role` (役割の名前を持つフィールド) のどちらかも書く |
| `scope.of` | 行がどの範囲に属するかを示すフィールド (表ごと) |
| `permissions` | ヘルパーの期待: ヘルパーを探すモジュール (src からのパス) |
| `writes` | ヘルパーの期待: 表ごとのヘルパーと引数に渡す行のフィールド。役割の表: 表ごとに必要な行い (例: `edit`)。フィールドで行いが違うときは `"projects.title": "rename"` のように `表.フィールド` で書き、表の行いより優先する |
| `roles` | 役割の表: 役割ごとに行い (例: `read` `edit` `manage`) ができるか |
| `domain` と `decisions` | 役割の表: 行いごとに domain の関数で書いた判断の式。式では `actor` と `project` と `membership` を使える |

役割の表の期待では 4 つの性質を検証します。

- `WritesFollowRule`: 通った書き込みの書き手の今の役割が表のその行いを許す。役割は表の行から直に決める。domain の関数は使わない。
- `RemovedMemberCannotWrite`: 通った書き込みの書き手はその範囲の持ち主かメンバーである。
- `OwnerOnlyWrites`: 持ち主だけが許される行い (テンプレートでは `manage`) の書き込みは持ち主だけが通す。
- `DomainMatchesTable`: どの状態でもどの利用者とどの範囲でも `decisions` の判断が表と同じ。oracle のテストと同じ関数と同じ表を使う。

ヘルパーの期待では `WritesFollowRule` と `RemovedMemberCannotWrite` だけを検証します。`WritesFollowRule` は書き込みが期待のヘルパーも通ることです。

テンプレートでは書き込みを 6 つ検出します。

- TodoEditor の `todos.title` と `todos.done`
- MemberEditor の `memberships.canEdit`
- ProjectNote の `projects.note`
- サーバー操作 `createTodo` (insert) と `deleteTodo` (delete)

テンプレートでは次を確認しています。

- 元のテンプレートは通ります (7776 状態)。
- `todo-editor-read-check` は TodoEditor が `assertCanReadTodo` しか呼ばない変種です。`WritesFollowRule` が破れます。反例は 1 手です。p2 を読むだけの alice が t3 の title を書けます。
- `guard-can-read-for-edit` は `requireProjectAccess` が `canEdit` を `canReadProject` で決める変種です。`WritesFollowRule` が破れます。反例は上と同じ 1 手です。
- `project-access-any-member-writes` は `projectAccess` がメンバーなら誰にも `write` を返す変種です。`WritesFollowRule` が破れます。反例は上と同じ 1 手です。
- `can-read-anyone` は `canReadProject` がいつも true を返す変種です。`DomainMatchesTable` が最初の状態で破れます。carol が p1 を読めると判断されます。書き込みは `canEditProject` が拒否するのでほかの性質では見つかりません。
- `note-edit-check` は ProjectNote が `assertCanEditProject` で確認する変種です。`OwnerOnlyWrites` が破れます。反例は 1 手です。p1 の書けるメンバーの bob が p1 の非公開のメモを書けます。
- `membership-other-project` は `assertCanManageMembership` がメンバーシップのプロジェクトを確認しない変種です。`WritesFollowRule` が破れます。反例は 1 手です。p2 の持ち主の bob が p2 を渡して p1-bob の canEdit を書けます。自分の権限を変えられます。
- `delete-todo-other-project` は `deleteTodo` が todo のプロジェクトを確認しない変種です。`WritesFollowRule` が破れます。反例は 1 手です。p1 の持ち主の alice が p1 を渡して p2 の t3 を消せます。
- `todo-editor-no-check` は TodoEditor が利用者しか確認しない変種です。`RemovedMemberCannotWrite` が破れます。反例は 1 手です。どのプロジェクトのメンバーでもない carol が t1 の title を書けます。
- `missing-membership-can-edit` は `loadProjectContext` がメンバーシップの無い人を書けるメンバーとして返す変種です。`RemovedMemberCannotWrite` が破れます。反例は上と同じ 1 手です。

生成器の訳し方は `<formal>/app/exprs` の小さなアプリで確認しています。実アプリで生成器が止まった形 (FormData の読み取りと入力の検査、`find(...) ?? null`、for の中の書き込み) を持ちます。元のアプリは通ります。`<formal>/src/app-model/exprs-variants.ts` の 3 つの壊した版 (権限を確かめない `createTask`、`!==` の `find`、where の無いコメントの削除) はどれも `WritesFollowRule` が破れます。

fixture では次を確認しています。

- 元の fixture は通ります (2736 状態)。
- `todo-editor-read-check` は TodoEditor が `assertCanReadTodo` しか呼ばない変種です。`WritesFollowRule` が破れます。反例は 2 手です。bob の canEdit が false になります。それでも bob は t1 の title を書けます。
- `todo-editor-no-check` は TodoEditor が利用者しか確認しない変種です。`RemovedMemberCannotWrite` が破れます。反例は 1 手です。どのプロジェクトのメンバーでもない outsider が t1 の title を書けます。

アプリ用のモデルは TLC の worker を 1 つで実行します。幅優先の順が決まるので反例は最短になります。

## コンパイラの性質

この約束は TLA+ で書きません。順番の問題ではないからです。コンパイラという 1 つの関数のすべての入力についての約束です。コンパイラは数百のファイルからなり手で書いたモデルでは表現できません。そこで reactive-state 68a038d の本物の `compileApp` に fast-check で作った `.reactive.tsx` を渡します。

作る部品はサーバー部に見分けやすい名前の値 (`srvUserQ7` など) を持ちます。その値を 8 種類の場所のどれかに置きます。場所はマークアップと属性とイベントハンドラと条件とローカルの定数とクロージャと反応する子の props と状態の初期値です。包み方 (`String()` やテンプレート文字列や `??`) も変えます。性質は次のとおりです。

- コンパイラが拒否した場合は問題としません。
- 受け入れたらブラウザ向けの出力にサーバー部の名前が出ません。`@/db` `@/permissions` `@/auth` `@arkorlab/reactive-state/server` も出ません。ブラウザ向けの出力とは `*.client.tsx` と `'use client'` で始まるファイルです。

既定は 100 回で seed は 20261210 です。`--runs` と `--seed` で変えます。壊した変種は `compiler/reads.ts` の拒否を 1 つ外したコピーです。外すのは「server part の値をブラウザが読む」拒否です。コピーでは最初の 1 回で漏れが見つかります。

## 範囲と前提

検証はモデルとその上限についての主張です。システム全体の証明ではありません。

| 検査 | 上限と前提 |
| -- | -- |
| OptimisticConvergence | タブ 2 つ (別のセッション)。タブごとに書き込み 2 つ (値 5 の set と +1 の apply)。送信か応答の消失 1 回。表は authority が持つ。再送を諦める経路 (UNCERTAIN) とオフラインは扱わない。およそ 560 万状態で 30 秒。 |
| Revocation | メンバー 1 人と持ち主 1 人。データの変更 2 回。書き込み 2 回。描画は 1 ステップで読むとみなす (external の表でも)。セッションの終了は扱わない。 |
| RowChangedRetry | 1 つの apply (+1)。送信 3 回。ほかの書き手の +10 が 3 回。行の削除は扱わない。時間切れと停止を起こすのは `_faults` と `_finding` だけ。 |
| DeployRollback | デプロイ A と B。B をデプロイしてから A へロールバックする。リクエスト 2 本。keep は 0 と 1。Cloudflare が 1 つのリクエストを 1 つの edge のバージョンで実行することは前提とする。reactive-state の呼び出しではページの build と authority の build だけを部品として数える。 |
| AppPermissions | seed の行から始める。環境は行を消すことと真偽値を切り替えることだけ。文字列のフィールド (ownerId や projectId) は変えない。行を追加しない。props とサーバー操作の引数は seed の id から選ぶ。親コンポーネントのサーバー部は数えない。authority は親も再生するのでここでの判定は厳しめになる。サーバー操作の権限の確認と書き込みは 1 つの手順とみなす (`db.transaction` の中)。書き込みの後の文は、その書き込みの確認に数えない。サーバー操作の書き込みは状態を変えない。行を消すことは環境が表す。読み取りの権限は書き込みの経路では確認しない。`DomainMatchesTable` が domain の関数の読む判断を表と比べる。 |
| コンパイラ | 上に書いた配置と包み方の組み合わせだけ。拒否された部品は数えるが内容は確認しない。 |

検証していないもの:

- Next.js 自身のバージョンの不一致の扱い。Upwind は切り替えの後の古いページの RSC と Server Action を新しい関数へ渡します (`core/src/request/classify.ts` の `dpl-mismatch`)。そこで何が起きるかは Next.js 次第です。
- `dpl` の付かない静的ファイル (例: `/sw.js`)。切り替えの後は新しいバージョンの内容になります。1 つのリクエストの中では混ざらないので性質には入れていません。
- authority の配布方法。Upwind は現在 authority を配布しません。モデルでは authority の build はいつでも変わりうるとしています。
- 外部の表での描画のスナップショット。Revocation は描画を 1 ステップとみなしています。

## 発見

今の設計で破れる性質です。`finding` の cfg に残しています。性質は弱めていません。

### 1. アプリ自身の DB の行への apply は再送で 2 回入ることがある

検査は `RowChangedRetry_finding_double_apply` (`NoDoubleApply`) です。時間切れか authority の停止の後に起きます。

反例 (TLC の最短の手順):

1. ページが apply を送ります。応答が来ないので同じ operation id で再送します (`store.ts` の `#unknown()`)。
2. authority が最初の送信を処理します。`fields.ts` の `writeField()` は受領を探しますが見つかりません。`row-writes.ts` の `applied()` が行を読んで `row.write(field, value, current)` で +1 を書きます。
3. 受領を入れる `committed()` の前に authority が停止します。UPDATE 文が `core.timeoutMs` を過ぎたときも同じです。Call は時間切れで終わり文だけが DB の中で後から終わります。
4. 再送が届きます。受領が無いので `applied()` は +1 の済んだ行を読みます。そしてもう 1 度 +1 を書きます。

害: 利用者が 1 回押した +1 が 2 を加算します。

コードの注釈もこれを認めています (`row-writes.ts` の 18 行から 20 行)。行はアプリのもので受領は authority のものです。だから同じトランザクションに入りません。上流に報告するかはオペレーターが決めます。報告するときの再現の手順の下書きです。この手順はまだ本物のコードで実行していません。

1. fixture を Drizzle の表に移します。`integer` の列を `useEstimate` のような apply で束ねます。
2. 別の接続でその行に `SELECT … FOR UPDATE` をかけます。`timeoutMs` (既定 5 秒) より長く持ちます。
3. +1 を 1 回押します。最初の呼び出しは時間切れになりページが再送します。
4. ロックを放します。行は +2 になります。

### 2. 表がアプリ自身の DB にあると再生の後に外されたメンバーの書き込みが入る

検査は `Revocation_finding_external_write` (`NoWriteAfterRemoval`) です。表を authority が持つときは通ります (`Revocation`)。

反例 (TLC の最短の手順):

1. bob が setter で書きます。authority の列で `fields.ts` の `replayed()` が TodoEditor のサーバー部を実行します。bob はまだメンバーなので通ります。
2. その間に持ち主のサーバー操作が bob のメンバーシップを消してコミットします。表がすべて external のアプリではサーバー操作は列の外で並行して実行されます (`operation-flights.ts`)。
3. `writeRow()` が行を書きます。bob が外された後の書き込みが行に入ります。

害: 外されたメンバーの最後の書き込みが通ります。窓は再生から行の書き込みまでです。

`replayed()` の読み取りと `writeRow()` の UPDATE は別の文です。同じトランザクションに入っていないことはコードで確認しました。本物のコードでの再現はまだです。再現の手順の下書きです。

1. fixture を Drizzle の表に移します。権限ヘルパーの読み取りの後に遅い問い合わせ (例: `pg_sleep(2)`) を置きます。
2. bob が title を書くのと同時に持ち主の操作で bob のメンバーシップを消します。
3. 行に bob の値が入ります。メンバーシップは消えています。

## 被覆の記録

各検査がモデル化するコードです。ここにあるファイルや関数が同期コミットの後に変わったらモデルを見直します。reactive-state のパスは `packages/reactive-state/src/` から書きます。Upwind のパスは `packages/` から書きます。

OptimisticConvergence (reactive-state):

- `runtime/store.ts`: `PageStore` の `#drain` `#next` `#send` `#unknown` `#acknowledged` `#settle`
- `runtime/operations.ts`: `reflects` `displayValue`
- `react/live-root.tsx`: 124 行と 233 行の revision の比べ
- `authority/fields.ts`: `writeField` の受領の確認と `committed`

Revocation (reactive-state):

- `authority/fields.ts`: `replayed` `writeField`
- `authority/replay.ts`: `replayPath`
- `authority/engine.ts`: `#run` `view` `update`
- `authority/operation-flights.ts`: 列の外で実行される操作
- `react/live-root.tsx`: 124 行

RowChangedRetry (reactive-state):

- `authority/row-writes.ts`: `applied` `writeRow` `ATTEMPTS`
- `sql/postgres-rows.ts`: `write` の held の条件
- `authority/fields.ts`: `writeField` の `core.db.operation` と `committed`
- `authority/evaluation.ts`: `Call` の時間切れ
- `runtime/store.ts`: `#unknown` `MAX_ATTEMPTS`
- `runtime/store-answers.ts`: `isDefinitive`

DeployRollback:

- reactive-state `authority/bindings.ts`: `verifyBinding` `verifySubscription` の build の比べ
- reactive-state `cloudflare/object.ts`: 1 つの build を実行する authority
- Upwind `upwind/src/deploy/edge-version.ts`: `bindingsOf` の `POINTER`
- Upwind `edge/src/standalone/pointer.ts`: `pinnedPointer`
- Upwind `edge/src/route.ts`: `serveFromPointer`
- Upwind `edge/src/strategies/continuation-resume.ts`: シェルの続き
- Upwind `deploy/src/manifest.ts`: キャッシュの scope
- Upwind `upwind/src/deploy/names.ts`: `functionScriptName`
- Upwind `upwind/src/deploy/activate.ts`: `activate`
- Upwind `upwind/src/deploy/rollback.ts` と `upwind/src/deploy/retention.ts`

CompilerNoServerValues (reactive-state):

- `compiler/index.ts`: `compileApp`
- `compiler/reads.ts`: `browserRead` の server の拒否
- `compiler/emit-client.ts`: ブラウザ向けの出力

AppPermissions (reactive-state):

- `docs/concepts/authorization.md` の「Writes: the replay」が述べる再生
- `authority/replay.ts`: `replayPath`
- `fixtures/next-project-todo/src`: `permissions.ts` `db.ts` `components/*.reactive.tsx` `hooks/use-estimate.ts`

AppPermissions (このリポジトリの `template/src`):

- `domain/authz.ts`: `projectAccess` `canReadProject` `canEditProject` `canManageProject` `belongsTo`
- `domain/authz.oracle.test.ts`: `TABLE` (期待の `roles` と同じことを `npm test` が確認する)
- `data/access.ts`: `loadProjectContext`
- `data/db.ts`: 表と seed
- `data/todos.operations.ts`: `assertCanEdit` `createTodo` `deleteTodo`
- `features/todos/todos.authz.ts` と `features/members/members.authz.ts` と `features/settings/settings.authz.ts`
- `features/todos/todo-editor.reactive.tsx` と `features/members/member-editor.reactive.tsx` と `features/settings/project-note.reactive.tsx`
- `.atemplate/verify.json`: `matrix` の利用者と期待 (期待の `outsider` の carol と役割の表がこれに合う)

## 同期コミット

- reactive-state: `68a038d84d5bd34d53fa02a7b06cdea454b86cee`
- Upwind: `504cd976abfd4247c5407d166f3b0fd2a6744db8`

この 2 つのコミットでモデルがコードを反映していることを確認しました。バージョンを上げたら次の順に進めます。

1. 被覆の記録のファイルの差分を読みます。
2. モデルを修正します。
3. `node formal/run.ts` が期待どおりになることを確認します。
4. ここと `<formal>/src/reactive-state.ts` の `REACTIVE_STATE.commit` を進めます。

検証できなかった検査があるうちは同期コミットを進めません。積み重なったずれをまとめて修正するときは pstack の `/maintain-formal-verification-skill` を使います。
