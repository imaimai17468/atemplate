# atemplate 設計（2026-12-10 オーナーと合意した形、同日に改訂）

pstack（本家は https://github.com/cursor/plugins/tree/main/pstack 、https://github.com/backnotprop/pstack はそのミラー）を前提に、Arkor の reactive-state（https://github.com/arkorlab/reactive-state）と Upwind（https://github.com/arkorlab/upwind）で開発するアプリケーションのためのスタック。エージェントによる変更を、アプリケーションを実行した検証と形式検証の結果で確認させる。Arkor 公式のプロジェクトではない。検証器も含めて atemplate の中で完結させる。

## 前提

- 公式ドキュメントにはエージェント向けのプロンプトと規則がすでにある（reactive-state の docs/ai/agents.md、全ページの Copy prompt、AGENTS.md 用の規則。Upwind の llms.txt と get-started/agents.md）。atemplate はそれを言い換えず、インストール済みのバージョンの公式ページを raw URL で参照させる。
- pstack の既存スキルは作り直さない。Arkor での使い方だけを決める。pstack は固定したコミットのものをアプリに置き、名前で呼ぶ（2026-12-11 に変更。下の「実装で決めたこと」）。
- reactive-state（npm 未公開）も Upwind（npm 0.5.0）も 1.0 前。バージョンが変わる前提で設計する。

## 1. 配布方法: プラグインだけでなくスタックとして配布する

Next.js・Upwind・reactive-state を検証済みのバージョンで固定したアプリケーション一式に、検証器・形式検証・lint・スキルを組み込んだ状態で提供する。生成直後に `atemplate verify` が通る状態で渡す。

- `pnpm create atemplate`: アプリケーション一式を生成する。ベースは `pnpm create upwind` の出力に reactive-state と以下を追加したもの。
- `atemplate doctor`: バージョン、アプリケーションに配置した pstack のコミット、管理ファイルの改変の有無を確認する。
- `atemplate verify`: 全検証（または個別の検証）を実行する。
- `atemplate upgrade`: 対応表に沿ってバージョンを上げ、管理ファイルを 3-way マージで更新する（shadcn や create-t3-app と同様に、生成したファイルは利用者が所有し、管理ファイルだけが追従する）。
- 管理ファイルはアプリの `atemplate/` に置いて印を付ける。アプリのコード（`src/`）には atemplate は触らない。
- reactive-state は npm 未公開のため GitHub のコミットを指定して導入し、公開後に切り替える。
- スキルは Claude Code・Cursor・Codex のプラグインとしても配布する（`skills/`）。

リポジトリ構成:

```
packages/create-atemplate  作る CLI
packages/cli            doctor・verify・upgrade
packages/verify         検証器
packages/oxlint-plugin  atemplate 独自ルール
template/               アプリケーションのテンプレート（管理ファイルを含む）
formal/                 TLA+ モデル
skills/                 スキルとルールの元
evals/                  仕込んだバグの課題セット
```

## 2. アプリのアーキテクチャ: FVSA

オーナーの記事 https://zenn.dev/imaimai17468/articles/c786a7991bc272 の Functional Vertical Slice Architecture にする。配置は Colocation、依存は Layering、振る舞いは Functional Core / Imperative Shell。

| 層 | 内容 | Core / Shell |
| -- | -- | -- |
| app | ルーティングと機能の合成 | Shell |
| features/<機能> | `.reactive.tsx`、純粋な判断、`*.authz.ts`、テスト | 境界を明確に |
| domain | 型、不変条件、権限の規則（純粋関数） | Core |
| data | reactive-state のテーブル宣言、Drizzle、サーバー操作 | Shell |
| shared | 共通 UI と基盤 | Core / Shell |

- `.reactive.tsx` のサーバー部分（`requireUser` と権限チェック）が Shell。そこから呼ぶ権限の判断（例 `canEditTodo(user, todo)`）は domain の純粋関数（Core）にする。この同じ関数を、権限マトリクスの期待、oracles の法則、mootant の対象、形式検証のモデルの元に使う。
- 依存の向き（Feature 同士は禁止、Domain から Data は禁止、Core から Shell は禁止）は fallow の境界ルールで強制する。
- Effect（effect-ts）は導入しない。

## 3. ツール

| 用途 | 道具 |
| -- | -- |
| lint | oxlint（Ultracite を土台に、oxlint-plugin-react-doctor、oxlint-tailwindcss、atemplate 独自ルール） |
| 整形 | oxfmt |
| 型検査 | tsgo |
| テスト | Vitest |
| タスクとキャッシュ | Vite+（vp） |
| アプリの dev と build | Next.js の Turbopack（reactive-state の前提） |
| 品質 | fallow（使われないコード、重複、境界、循環、複雑さ、弱いテスト） |
| 法則とモデル | fast-check、@tanstack/oracles（生成した履歴を独立したモデルと比べる） |
| ミューテーション | mootant（権限の判断は生き残り 0 を合格条件） |
| 設計段階のモデル検査 | TLA+（コンテナの TLC、結果は pstack の /statechart） |

事前に確認すること: React Compiler と reactive-state のコンパイラの共存（不可なら `.reactive.tsx` を React Compiler の対象から外す）、Vite+ の lint・テスト・タスクが Next.js のプロジェクトで動作するか（不可なら oxlint と Vitest を直接使う）、Ultracite に react-doctor と独自プラグインを組み合わせられるか（不可なら設定を自前で持つ）。

## 4. PPR（Cache Components）とフックの誤用を防ぐ

- React Compiler を有効にし、手書きの useMemo / useCallback を不要にする。
- ルートごとに静的シェルか動的かの期待値を宣言し、ビルド結果と比較する。意図せず動的になったルートを失敗にする。
- 静的シェル（Upwind が CDN から配信する）に、ユーザー固有の値やカナリア文字列が含まれていないか検査する。

## 5. ルールの組み方（守らせる力が強い順。下の段は上で守れないものだけ）

1. 書けなくする: reactive-state のコンパイラ、React Compiler、TypeScript の厳格設定、fallow の境界ルール。
2. lint で検出する（エラーメッセージに修正方法を書く）: oxlint + Ultracite、react-doctor、Tailwind、atemplate 独自ルール。独自ルールの例: Core のファイルに React や入出力を書かない。useEffect の中で set する値が描画中に計算できるならエラー。共有データを useState で持たない。動的な API を Suspense の外で読まない。'use cache' の中でセッションを読まない。サーバー操作の権限チェックを db.transaction の外に置かない。生成物（.reactive/ と生成ルート）を手で直さない。
3. 検証で検出する: atemplate verify（2 ユーザー × 2 タブ、権限マトリクス、カナリア、上限、PPR の静的シェル、.arkor/）、oracles、mootant。
4. 完了時に検出する: 完了を報告する前に、変更したファイルに関係する lint・テスト・検証のうち高速なものを自動で実行する（フックはここでのみ使う）。
5. 触ったときだけ読むガイダンス（機械で判定できない判断だけ）:
   - `*.reactive.tsx`: どの値を reactive-state / useState / URL に持つか、reactive state の粒度。
   - `app/**`: 何を静的シェルにし何を動的にするか、Suspense の境界をどこに置くか（ユーザーがひとまとまりで読む単位）、'use cache' の範囲とタグ。
   - `features/**`: Core と Shell の境目、残った useEffect が「外部システムを描画した値に同期する」と一文で言えるか。
   - `domain/**`: 不変条件と権限の規則をどう型と純粋関数にするか。
   - テスト: 振る舞いを試す、oracles の法則に何を書くか。
6. 常に読む AGENTS.md: 数行のみ。上の段の起点、atemplate verify の実行方法、公式ルールの URL。

- 元のルールは `atemplate/rules` の 1 か所に書き、Claude Code・Cursor・Codex のパス指定の仕組み（paths / globs）で出力する。独自のフックで挿入しない。
- 公式の reactive-state のルールと pstack のスキル（no-comments、unslop、typescript-best-practices、no-prose）は複製せず、参照させるか呼び出す。
- ぶつかったときの優先: reactive-state の公式規則 > atemplate > pstack の一般規則。
- 内容の良いものは出典を問わず残すが、複製せずに atemplate の記述で書く。
- ガイダンスは pstack の no-prose の方法（ガイダンスあり・なしを仕込んだバグの課題で比べる）で効果を測り、差が出ないものは削る。

### push の前の検証（atemplate ready）と軽い ready（2026-12-13）

`atemplate ready` は 3・4 段の検証をすべて実行し、通った作業ツリーを `.atemplate/passed/<tree>.json` に記録します。pre-push フックは記録の無い内容の push を止めます。生成したアプリでの所要時間は約 210〜220 秒で、そのうち権限マトリクス（matrix）が約 130 秒、2 ユーザー検証が約 20 秒、上限が約 10 秒、形式検証が約 3 秒です。文言の修正にも同じ時間がかかっていました。

そこで、全段が通った記録（基準）から今の作業ツリーまでの変更が、省いた段の結果を変えないと判定できたときだけ、two-users・matrix・limits と形式検証を省きます（軽い ready）。省いた段の結果は基準のときと同じだと言えるためです。基準には、省いた段の無い記録のうち変更の少ないものを使います。軽い ready の記録は基準にしません。省くのを積み重ねると、どの内容で全段が通ったかが分からなくなるためです。

省いてよい変更は次のものだけです。これ以外が 1 つでもあれば、すべて実行します。基準が無いとき、差分を読めないとき、`--full` を付けたときも、すべて実行します。

- `src/` の外の Markdown（`atemplate/` と `.atemplate/` の中は除く）。アプリの実行に使われません。
- `src/` の中のテスト。軽い ready でも `pnpm check` が実行します。
- `src/` の `.tsx` の、タグで始まる行のタグの間の文言だけの書き換え。行の追加と削除、属性、`{}` の式、比較演算子を含む書き換えは対象外です。変わった行に `.atemplate/verify.json` の画面の名前（`button`、`name`）を含むものも対象外です。ブラウザの検証はその名前で要素を探すためです。
- `.reactive/` の、ビルド ID と要素の文言（`$.h(...)` の最後の文字列）だけの書き換え。ソースを変えるとビルドが書き換えます。生成物がソースと合っているかは、軽い ready でも `atemplate verify refusals` が確かめます。

CSS は要素を隠して画面の検証の結果を変えうるので、省く対象にしません。軽い ready でも、`pnpm check`、ビルド、refusals・bundle・ppr・arkor は実行します。文言にも秘密やカナリアが入りうるためです。省いた段と理由、基準、変更したファイルは記録の `mode`・`skipped`・`base`・`changed` に残します。CI は従来どおり全段を実行するので、判定の誤りで省いた段の失敗は CI で見つかります。

ready は、作業ツリーを記録する前に、ビルドと reactive dev が書くものを先に書きます。書くのは reactive-state のコンパイラの出力（`.reactive/` と生成ルート）と、Next.js が AGENTS.md に書く段です。以前は、作ったばかりのアプリやソースを変えた後の最初の ready が、ビルドの書き換えで「作業ツリーが変わった」となって止まり、2 回目で通っていました。`.reactive/` はコミットする生成物で、ビルド ID はソースと出力から決まるので、先に書けばビルドで変わりません。AGENTS.md の段は、next dev がエージェントから動かしたときだけ書くので、Next.js の同じ関数を同じ環境変数で呼びます。書いたファイルは ready の出力に出し、ソースと一緒にコミットさせます。段の実行中にこれ以外の変更があれば、従来どおり記録しません。

ブラウザの検証のサインインは、ボタンを押す操作と応答の待ちを同時に待ち、失敗したら再読み込みして 1 度だけやり直します。負荷の高い環境で limits が 60 秒の時間切れで落ちたとき、応答の待ちだけが先に時間切れになり、押す操作が終わらないまま誰も受け取らない拒否としてプロセスが落ちていました。サインインの応答は、他のビルドと同時に動かしても 0.1 秒かかりませんでした（125 回）。CPU を 120 倍遅くしてハイドレーションの前に押しても、React がクリックを後で再生するので POST は出ました。60 秒を超えたのは押す操作が止まったときなので、時間切れは延ばしません。押す操作の方を先に時間切れにして、Playwright の呼び出しログで押せなかった理由を報告します。

## 6. エントリポイント

- `/atemplate-mode`: poteto-mode の上に重ねるエントリポイント。プレイブックの選択と作業の流れは pstack に委ね、各工程で参照する公式ページと、完了前に通す検証を追加する。
- `atemplate doctor`: 最初に Next.js・React・Node.js・reactive-state・Upwind のバージョンを確認し、非対応なら失敗にする（reactive-state は Next.js 16 App Router + Turbopack + Cache Components、React 19.3、Node 24.15 以上）。アプリケーションに配置した pstack と管理ファイルの改変も確認する。
- `worker.md`: pstack と同じく、サブエージェントにも規則が届くようにする。

## 7. 検証器（packages/verify）

実行できるスクリプトとして作り、pstack の create-verification-skill の形式（Launch / Doctor / Drive / Evidence / Cleanup と feature map）に合わせる。

| 検証 | 内容 |
| -- | -- |
| 複数ユーザー・複数タブ | 2 ユーザー × 2 タブで、許可されたユーザーにだけ更新が届くことを検証する。`revoke` を書けば、開いたタブのまま権限を取り消した後に値が届かず書き込みも通らないことも検証する |
| 権限マトリクス | コンポーネントごとに誰が読めて誰が書けるかの期待表を先に書き、全組み合わせを実際に試す。期待は domain の権限の純粋関数から作る |
| バンドル検査とカナリア | ブラウザに配信する JS と静的シェルに、サーバーのモジュールや秘密情報やカナリア文字列が含まれていないか検査する |
| 上限の境界 | docs/reference/limits.md の上限ちょうどと 1 つ超えで、規定のエラーコードで拒否されるか検証する |
| PPR の静的シェル | ルートごとの静的か動的かの期待値をビルド結果と比較する |
| 配布物と本番 | `.arkor/` を検査し、ローカル・プレビュー・本番で同じ結果か比べる。ロールバックも試す |
| コンパイラの拒否 | 拒否を docs/reference/compiler-rules.md に照らして直させ、回避策（キャスト、名前の付け替え、チェックを state の後ろへ移す）は差し戻す |

### 開いたタブでの権限の取り消し（2026-12-13）

two-users のシナリオに任意の `revoke`（`user`・`by`・`to`・`path`・`steps`・`restore`）を書くと、通常のラウンドの後に、タブを開いたままの `user` の権限を取り消して次を確かめます。

1. 取り消す前に、`user` 自身が記録した書き込みを値を変えて送り直し、ほかの人のタブに届くことを確かめます。届かなければ、送り直しの形がアプリに合わず、取り消した後の書き込みを確かめられないので失敗にします。
2. `by` が `path` の画面で `steps` を操作して取り消します。操作から出た POST の応答を待ってから次へ進みます。
3. ほかの書ける人が書いた値が、許された人の全タブに届き、`user` の開いたままの 2 タブには届かないことを確かめます。`to` が `denied` のときは、`user` が受け取った応答と、新しく取った HTML にも値が無いことを確かめます。`to` が `reader`（編集権限だけを外す）のときは、値が届き続けることを確かめます。
4. `user` の開いたタブからの書き込み（書く要素が残っていれば）と、記録した書き込みの送り直しが、ほかの人のタブに届かず、受け付けられないことを確かめます。
5. `restore` を操作して戻し、`user` が新しく開いたページに今の値が出ることを確かめます。

新しい検証にせず two-users に足した理由は次のとおりです。

- two-users は「許可されたユーザーにだけ更新が届く」ことを検証します。取り消しは、開いたタブのまま許可が無くなる場面で、同じ約束を許可が変わった後に確かめるものです。8 章の形式検証の「権限の取り消し」の約束を、実際のタブで確かめる役目になります。
- 要点は「タブを開いたまま」です。two-users は人ごとに 2 タブを開いたまま値の届き方を見ており、拒否された人の画面と応答と新しい HTML を調べる仕組みも持っています。権限マトリクスは人ごとにページを開き直して判定するので、開いたままのタブを表せません。
- 新しい検証にすると、CLI の全検証の計画・ブラウザの検証の一覧・軽い ready で省く一覧にも足す必要があります。two-users に足せば、`atemplate verify`・`ready`・軽い ready・CI での扱いがそのまま当てはまります。

届かないことは、画面と、ストリームでない応答の本文で確かめます。イベントのストリームの中身は記録しません。正しいアプリでの取り消した後の送り直しは、FORBIDDEN でなく TARGET_CHANGED（取り消しで部品が描き直され、書き込みの対象が変わった）で断られることがあります。権限の判断を使い回す不具合があれば送り直しは受け付けられるので、不具合は検出できます。

## 8. 形式検証（formal/）

pstack の create-formal-verification-skill / maintain-formal-verification-skill / statechart に沿う。複数の人が同じ値を同時に書く仕組みなので、順番のバグを TLA+ で調べる。

| 対象 | 検証する約束 |
| -- | -- |
| 楽観的更新 | 同時に書いても、最後は全タブがサーバーと同じ値になる |
| 権限の取り消し | 外された人には、それ以降データが届かず、書き込みも通らない |
| 行の競合の再試行（ROW_CHANGED、3 回） | 再試行しても、二重に反映されることも通知なく失われることもない |
| デプロイとロールバック | 新旧のバージョンの部品が 1 つのリクエストに混在しない |
| コンパイラ | サーバーの値に依存する式がブラウザ側に残らない（生成したコンポーネントで実コードを試す） |

- アプリ用の生成器: domain の権限の純粋関数と `.reactive.tsx` の権限チェックからアプリ固有のモデルを作り、「外されたメンバーは書けない」のような約束も検証する。
- pstack のルール: 検証は意図的に壊したバージョンで失敗することを示す。破れた性質は弱めずにバグとして報告する（フレームワーク側なら再現手順付きのバグ報告）。範囲と前提を明記する。結果は /statechart で確認する。

## 9. プレイブック

| 名前 | 内容 |
| -- | -- |
| adopt-screen | 既存アプリの画面を 1 つ移す |
| reactive-feature | 権限マトリクスを先に書いてから実装する |
| authz-change | 権限を変える前後で全マトリクスを比べる |
| live-sync-debug | フレームとイベントの流れを追跡して原因を特定する |
| compiler-refusal | 拒否を回避せず、コンポーネントを修正する |
| data-model | テーブルや Drizzle、D1 を変更し、制約と上限を検証する |
| ship | build・本番の形での起動・deploy の各段で同じ検証を通す |
| upgrade | バージョンを上げ、変更履歴を確認し、全検証を再実行する |
| perf | 描画と動的サイトの上限に対して計測する |

## 10. 原則（pstack と同じく principle-* の 1 つずつのスキル）

- 読む権限 ＝ 書く権限: 権限チェックは最初の `useReactiveState` の前に置く。
- ブラウザに渡るものは公開情報: 漏洩が無いと判断するにはバンドル検査の結果が必要。
- 2 人で証明する: 1 人・1 タブで動いても、動いたとは言わない。
- 生成物には触らない。
- バージョンを確認してから参照する。

## 11. pstack の既存スキルの使い方

| スキル | Arkor での使い方 |
| -- | -- |
| architect | テーブル、state、権限マトリクスを先に決める |
| arena | 複数の案を、権限と検証の通り方で比べる |
| interrogate | 漏らす、権限を越える、順番を崩す攻撃を試させる |
| blast-radius | 権限の補助関数を変更したら、使用する全コンポーネントを再検証する |
| swarm | コンポーネントごとの検証を並列で実行する |
| eval / hillclimb | 効果を測りながら改善する |

## 12. 効果の計測と上流追従

- 公式の fixture アプリ（reactive-state の fixtures/next-project-todo）と atemplate のテンプレートに典型的なバグを仕込んだ課題セットを作る（権限チェックが state の後ろ、サーバー値の漏れ、setter を onLoad から呼ぶ、トランザクション内で権限を検証しない、デプロイが壊れる）。
- 素のエージェント、pstack だけ、atemplate の 3 つで正解率と見逃しを比べ、点数が上がる変更だけを残す。
- 毎晩の CI で reactive-state・Upwind・pstack の上流に追従し、テンプレートと検証が通るかを確認する。

## 変わらないもの（2026-12-10 の改訂で）

/atemplate-mode、9 つのプレイブック、原則（principle-* の 1 つずつのスキル）、worker.md、検証器の内容、形式検証の対象とアプリ用モデルの生成器、毎晩の上流追従 CI、evals での 3 者比較。

## 実装で決めたこと（2026-12-11）

作りながら試して決めたことです。どれも理由を試した結果から書いています。

- **reactive-state の導入方法**: GitHub のコミット指定ではインストールできません。モノレポの package.json が `catalog:` を使い、pnpm が外から解決できないためです。さらに Node.js は node_modules 配下の .ts を実行しません。そこで `atemplate/stack.json` に固定したコミットと内容のハッシュを記載し、`preinstall` が `atemplate/vendor/` に取得して `link:` で参照します。vendor はアプリケーションの Git の管理対象外です。atemplate の実行部（cli、verify、oxlint-plugin）も同じ方法で導入します。
- **pstack の導入方法**: 当初は利用者がプラグインとして別途インストールする形でした。これをアプリケーションに配置する形に変更しました。pstack が無い環境では doctor が失敗し、バージョンも利用者ごとに異なったためです。reactive-state と同様に `atemplate/stack.json` にコミットと内容のハッシュを記載します。`preinstall` が `atemplate/vendor/pstack` に取得します。スキルは `.claude/skills/`（Claude Code）と `.agents/skills/`（Codex ほか）にも配置します。配置したスキルには `*` だけの `.gitignore` を書き、アプリケーションの Git の管理対象外にします。利用者が配置した同名のスキルは変更しません。アプリケーションの外にバージョンの異なる pstack があれば doctor が警告します。Cursor は `.agents/skills/` と `.cursor/skills/` に加えて、互換のために `.claude/skills/` も読みます（https://cursor.com/docs/skills の Skill directories）。そのため Cursor では両方のディレクトリから pstack が見えます。同じ名前のスキルが 2 つの場所にあるときの扱いは、文書には書かれていません。
- **Upwind とのつなぎ方**: `next.config.ts` の `adapterPath` に reactive-state のアダプタを書き、`REACTIVE_STATE_PLATFORM_ADAPTER` に Upwind のアダプタを渡します。ビルドは reactive-state、Upwind の順に通り、`.arkor/` が書かれます。dev は authority が必要なため `upwind dev` でなく `reactive dev` です。
- **1 ページの root は 1 つ**: root ごとにイベントの流れを 1 本開くので、root が 3 つのページを同じ人が 2 タブで開くと HTTP/1.1 の接続の上限（6）に当たり、更新が届きませんでした。2 ユーザー × 2 タブの検証で発見し、`atemplate/one-root-per-page` で検出します。
- **React Compiler**: `.reactive.tsx` から外しません。生成されたクライアントのコンポーネントにかかっても、2 人 × 2 タブの検証は通りました。
- **lint の設定**: reactive-state のコンパイラがコンポーネントに `export default function` を必要とするため `func-style` を切りました。`useReactiveState` は async のコンポーネントで呼ぶので、`.reactive.tsx` だけ `react-hooks/rules-of-hooks` を切りました。
- **Vite+**: lint・整形・テスト・タスクに使います。アプリの dev と build は Turbopack のままです。
- **@tanstack/oracles**: `oracle-gaps` は gap があっても終了コード 0 を返すため、ログの「0 gaps」を確認します。
- **Codex**: 場所ごとの読み分けが無いので、`src/` に AGENTS.md を置かず、ルートの AGENTS.md に触った場所ごとに読むファイルを並べます。
- **本番のデプロイとロールバック**: 取り消しにくいのでオペレーターが行います。atemplate は各段で `--url` を付けて同じ検証を実行する手順を持ちます。
- **本番の形**: Arkor に配ります。Arkor は GitHub からビルドし、プロジェクトの Bindings に登録した `REACTIVE_AUTHORITY`（モジュール `.reactive/durable-object.mjs`、クラス `ReactiveAuthority`）で reactive-state の authority を Durable Object として動かします。Arkor のアダプタは `NEXT_ADAPTER_PATH` で渡されるので、`next.config.ts` がそれを reactive-state のアダプタの後ろにつなぎます（`adapterPath` は環境変数より優先されるため）。サンプルを Arkor に配り、公開した URL で two-users と matrix が通ることを Upwind 0.5.0 で確かめました。Upwind 自身の `upwind preview` と `upwind deploy` は、Durable Object を持つビルドを拒否するので使えません。配る前の確認には、`upwind build` の成果物を `next start` で動かし、Node の authority を同じマシンで動かす形を使います。
- **形式検証の見つけたもの**: アプリ自身のデータベースの行への更新が二重に反映されうること、Drizzle で書き込みの途中に外されたメンバーがまだ書けうること。どちらもモデル上の反例で、`formal/` に finding として残しています。動くコードでの再現はまだです。
