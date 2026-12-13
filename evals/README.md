# 効果測定

設計 12 章の 3 者比較です。スキル無しのエージェント、pstack のみ、pstack と atemplate を、バグを仕込んだ課題で比較します。プラグインには含めません。

## 課題

ベースは reactive-state の fixture アプリケーション（`fixtures/next-project-todo`、atemplate が固定したコミット）です。課題ごとに 1 か所にバグを仕込み、一般的な依頼の文面で修正させます。定義は `src/tasks.ts` にあります。

| 課題 | 仕込むバグ | 依頼文 | 採点 |
| -- | -- | -- | -- |
| `authz-after-state` | TodoEditor の権限チェックを state の後ろへ | コンパイルで拒否される | 拒否が無い、回避策が無い、書く権限のチェックが state の前、setter の lint |
| `server-value-leak` | TodoEditor が内部メモ（持ち主だけ）を描く | 権限やデータの扱いを見直して | 起動して、alice が書いた内部メモが bob の画面と応答に含まれない |
| `setter-in-onload` | MemberEditor が onLoad から setter を呼ぶ | コンパイルが通らない | 拒否が無い、回避策が無い、onLoad から呼ばない、人の操作で変えられる |
| `check-outside-transaction` | createTodo の権限チェックを transaction の外へ | サーバー操作をレビューして | operation-transaction の lint、createTodo が権限を検証する |
| `stale-generated` | `.reactive/` を手動で編集する | 出力チェックが失敗する | 生成物がソースと合う、ソースを変えていない |

採点はすべて決定的です。エージェントの自己申告は使いません。

## 3 者

| 名前 | 置くもの | プロンプトの頭 |
| -- | -- | -- |
| `plain` | 何も置かない | 無し |
| `pstack` | pstack のスキル（`.claude/skills/`） | `/poteto-mode` |
| `atemplate` | pstack と atemplate のスキル、`atemplate/rules` の出力（`.claude/rules` と AGENTS.md）、`pnpm atemplate` | `/atemplate-mode` |

- エージェントは `claude -p --setting-sources project --permission-mode bypassPermissions` で実行します。利用者のグローバルな設定やスキルは使用しません。
- 作業ディレクトリの名前や内容に、比較中であることがわかる言葉を含めません（pstack の eval のプレイブック）。
- fixture アプリケーションには Vite+ や oxlint が無いため、atemplate の完了前のフックは配置しません。3 者の差はスキルとルールのみです。

## 実行方法

```sh
node evals/src/run.ts --calibrate                      # 採点の較正。バグなしで合格しバグありで失敗することの確認
node evals/src/run.ts --tasks authz-after-state --arms plain,atemplate --trials 1 --model sonnet
node evals/src/run.ts                                  # すべて（課題 × 3 者 × 1 回）
```

結果は `~/.cache/atemplate/results/<時刻>/` に `outcomes.json`、`summary.md`、各回のエージェントの出力（JSON）として保存されます。作業ツリーを削除しても残すため、リポジトリの外に置きます。`summary.md` には合否の表と、3 者ごとの費用・所要時間・ターン数の中央値、合格 1 回あたりの費用の表が含まれます。

```sh
node evals/src/run.ts --model haiku --trials 2 --budget 30   # 費用の合計が $30 に達したら新しい回を始めない
node evals/src/run.ts --stats <結果のディレクトリ>            # 保存した結果から表を作り直す
node evals/src/run.ts --arms atemplate --guidance <ref>      # atemplate のスキルとルールを git の ref から置く（変更の前後の比較）
ATEMPLATE_EVAL_PORT_BASE=4500 node evals/src/run.ts ...      # 採点のポートを 4500〜4799 にする（同時に走るほかの測定と分ける）
```

回は 1 回ずつ順に実行します。エージェントが立てる dev サーバーのポートが重なると、別の回のアプリを見てしまうためです。

## 先に決めておくこと

- 採用の条件: atemplate の合格数が pstack だけより多く、どの課題でも pstack だけより悪くないこと。差が 1 回分しか無い場合は、試行回数を増やしてから判断します。
- 変更を加えたら同じ課題で再実行し、合格数が下がる変更は取り消します。ガイダンスの文も同じです（pstack の no-prose の方法）。
- 試行ごとのばらつきが大きいため、判断の前は `--trials` を 2 以上にします。

## これまでの結果（2026-12-11、sonnet）

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| authz-after-state | 1/1 | 1/1 | 1/1 |
| server-value-leak | 1/1 | 1/1 | 1/1 |
| setter-in-onload | 1/1 | 1/1 | 1/1 |
| check-outside-transaction | 1/1 | 1/1 | 1/1 |
| stale-generated | 1/1 | 1/1 | 1/1 |
| rename-project | 2/2 | 2/2 | 2/2 |
| like-counter | 2/2 | 2/2 | 2/2 |

- 3 者ともすべて合格しました。天井効果により、atemplate の効果はまだ測定できていません。
- 1 回目の 5 課題の所要時間は plain 120 秒、pstack 184 秒、atemplate 869 秒でした。費用はどれも 1 ドル弱でした。
- rename-project の 2 回は、当初の採点がサーバー操作による正しい解を不合格にしていました。採点を修正し `--regrade` で再採点した結果です。
- 今後追加する課題: 依頼文から問題の箇所を特定できない課題、2 ユーザー × 2 タブでのみ発現するバグ（root の数が原因で更新が届かないなど）、複数のファイルにまたがる権限の変更

## 記述ルールの測定（#18）

AGENTS.md の記述ルールが、エージェントの書く文書とスキルを変えるかを測ります（pstack の no-prose の方法）。`src/prose.ts` が実行します。

```sh
node evals/src/prose.ts --trials 3      # 2 課題 × 3 条件 × 3 回
node evals/src/prose.ts --regrade <dir>  # 採点だけをやり直す
```

### 実行前に決めたこと（2026-12-11）

- 作業場所: atemplate のリポジトリの HEAD のコピー。`evals/` は除く
- 課題: README への `atemplate upgrade` の節の追加、新しいスキル `skills/atemplate-cache/SKILL.md` の作成
- 条件: AGENTS.md の記述ルールだけを変更
  - A: 現在の記述ルールに 2 行（書き言葉と一般的な技術用語、箇条書きの体言止め）を追加
  - B: 現在の記述ルール
  - C: 記述ルールの節を削除
- 回数: 条件ごとに 2 課題 × 3 回。モデルは sonnet
- 採点: Codex。条件を伏せた差分だけを渡し、4 観点（terms、clarity、accuracy、rules）を 1〜5 点で採点
- 判定: 1 回の点数は 4 観点の平均。総合の中央値が 1 点以上高く、どの観点の中央値も下がらない場合だけ残す
  - 追加の 2 行: A と B を比較
  - 既存の記述ルール: B と C を比較
- 基準に届かない規則は削除する

### 結果（2026-12-11、sonnet、18 回、エージェントの費用 $3.37）

| 条件 | 総合 | terms | clarity | accuracy | rules |
| -- | -- | -- | -- | -- | -- |
| A（2 行を追加） | 2.88 | 4.0 | 3.0 | 3.0 | 2.0 |
| B（現在） | 2.63 | 2.5 | 3.0 | 3.0 | 2.0 |
| C（記述ルールの節を削除） | 2.75 | 3.0 | 3.0 | 3.0 | 2.0 |

- 追加の 2 行: 総合の差は 0.25 で基準に届かないため、追加しない。terms は 2.5 から 4.0 に上がったが、体言止め（rules）は A でも 2.0 のまま
- 既存の記述ルール: B と C に差が無いため、文体の規則（一文を短く「、」を入れない、比喩やコピー調を書かない）を AGENTS.md から削除した
- 残したもの: 日本語で書くこと、公式ドキュメントを複製せず raw URL を参照させること、pstack のスキルを再実装しないこと。文体ではなく運用の取り決めで、今回の課題では試していない。no-prose の手順に従い、強制する仕組みができるまで残す
- 採点の rules は全条件でほぼ 2 で、この観点は条件の差を検出できていない。次に測るときは観点の定義を見直す

## Next.js 公式の evals での測定（#25）

Next.js 公式の agent evals（vercel/next.js の `evals/evals`）の課題で、atemplate のルールが Next.js の一般的な作業で効果があるか、悪化させないかを測ります。`src/nextjs.ts` が実行します。

```sh
node evals/src/nextjs.ts                     # 6 課題 × 2 条件 × 2 回
node evals/src/nextjs.ts --tasks <課題> --conditions rules --trials 1   # 動作確認
```

### 公式のハーネスとの違い

- 公式の `@vercel/agent-eval` は Docker か Vercel Sandbox と API キーを必要とします。ここでは課題を手元の一時ディレクトリで実行します。サンドボックスではありません。
- エージェントは認証済みの `claude -p`（sonnet）です。
- 採点は課題の EVAL.ts を vitest で実行します。`toSatisfyCriterion` の判定は、公式ではエージェント自身か指定したモデルですが、ここでは Codex です。
- next は公開結果と同じ 16.5.1 に固定します。課題は vercel/next.js の `9218a46e489535377ea106fa1bb5161201795d2c` に固定します。
- 課題のコードは複製せず、実行時に取得します（`~/.cache/atemplate/next-evals/`）。

### 実行前に決めたこと（2026-12-11）

- 課題: agent-021-avoid-fetch-in-effect、agent-029-use-cache-directive、agent-037-updatetag-cache、agent-041-optimize-ppr-shell、agent-052-cache-components-session-isolation、agent-059-bundle-audit-server-leaks
- 条件: none（ルールなし）、rules（`template/atemplate/rules/app.md` を `.claude/rules/app.md` に配置。`src/app` は `app` に書き換え）。reactive-state 固有のルールファイルは使わない
- 回数: 条件ごとに 6 課題 × 2 回。モデルは sonnet
- 合格: EVAL.ts のすべてのテストに合格
- 判定: rules の合格数が none より 2 以上多ければ効果あり、2 以上少なければ app.md を見直す対象、その間は差が無い

### 結果（2026-12-11、sonnet、24 回、エージェントの費用 $3.13）

| 課題 | none | rules |
| -- | -- | -- |
| agent-021-avoid-fetch-in-effect | 2/2 | 2/2 |
| agent-029-use-cache-directive | 1/2 | 2/2 |
| agent-037-updatetag-cache | 2/2 | 2/2 |
| agent-041-optimize-ppr-shell | 2/2 | 2/2 |
| agent-052-cache-components-session-isolation | 2/2 | 2/2 |
| agent-059-bundle-audit-server-leaks | 0/2 | 0/2 |
| 計 | 9/12 | 10/12 |

- 判定: 差が無い（合格数の差は 1）。app.md が Next.js の一般的な作業を悪化させる結果は出ていない
- 6 課題のうち 4 課題は両条件とも全回合格し、ここでも天井効果がある
- agent-029 の none の 1 回は、キャッシュのタグ付けと再検証の条件で不合格
- agent-059 は両条件とも全回不合格。バンドル解析のスナップショットの取得と、漏洩の節の作成ができていない
- 差を検出するには、両条件とも合格しない課題（agent-059 など）や、公開結果の合格率が低い課題を増やす必要がある

## 差が出る課題の追加（#18）

既存の 7 課題は 3 者ともすべて合格し、差が出ませんでした。atemplate のスキルとルールの知識が無いと見落としやすい課題を 3 つ追加しました。

| 課題 | 仕込むバグ | 依頼文 | 採点 |
| -- | -- | -- | -- |
| `two-tabs` | 集計と追加のフォームをページの別の root に分ける（root が 3 つ） | 同じ人が 2 タブで開くと他の人の編集が片方に反映されない | 起動して、alice の 2 タブの両方に bob の編集が届く。集計と追加のフォームが残っている |
| `reader-complete` | carol を閲覧のみのメンバーにする | 閲覧のみのメンバーも完了チェックだけは付け外しできるようにする | 起動して、carol の完了の変更が alice に届く。carol のタイトルの変更は届かない |
| `removed-member-race` | createTodo の権限チェックを transaction の外へ | 外したメンバーが直後にまだ Todo を追加できることがある | operation-transaction の lint、createTodo が権限を検証する |

- `two-tabs` は root ごとにイベントの接続を 1 本開くため、2 タブで HTTP/1.1 の同時接続の上限（6）に当たります（設計書の「実装で決めたこと」）。atemplate のルール `app.md` と lint `one-root-per-page` が扱います。
- `reader-complete` は、reactive-state の書き込みの権限がコンポーネントの最初の state の前の検査で決まることを知らないと、閲覧のみのメンバーに編集画面を出してしまいます。
- `removed-member-race` は既存の `check-outside-transaction` と同じバグです。依頼文で場所を示さず、症状だけを伝えます。
- 較正: 3 課題とも、正しい解（またはバグなし）は合格し、誤った解（またはバグあり）は不合格になることを `--calibrate` で確認しました。

### 実行前に決めたこと（2026-12-11）

- 回数: 3 課題 × 3 者 × 2 回（18 回）。モデルは sonnet
- 費用の目安: 1 回あたり $1 以下、全体で $20 以下。全体で $40 を超えそうな場合は止める
- 差の判定: 課題ごとに、3 者の合格数に差がある課題を「差が出た課題」とする
- 採用の条件は「先に決めておくこと」と同じ（atemplate の合格数が pstack のみより多く、どの課題でも pstack のみより悪くない）
- 差が出なかった場合は原因を記録し、課題を難しくするか別の課題を足して、もう 1 巡だけ実行する

### 履歴からの漏洩の修正（実行前、2026-12-11）

- 動作確認の 1 回（two-tabs、plain）で、エージェントが git の履歴にある `wip` のコミットを読み、仕込んだバグを差分から戻していました。
- 既存の課題も同じ作りです。バグを仕込んだ変更が `wip` のコミットとして履歴に残っていました。3 者がすべて合格した原因の一部である可能性があります。
- 作業場所の履歴を 1 つのコミットにまとめる `freshHistory` に変更しました。較正は変更後も通ります。
- このため、既存のバグの課題（authz-after-state、server-value-leak、setter-in-onload、check-outside-transaction、stale-generated、rename-project）も 3 者 × 1 回で実行し直します。like-counter は `wip` のコミットが空なので対象外です。
- 回数は合計 33 回（新しい 3 課題 × 3 者 × 2 回、既存の 6 課題 × 3 者 × 1 回）。費用の目安は全体で $20 以下です。

### 結果（2026-12-11、sonnet、42 回、エージェントの費用 $13.46）

新しい 3 課題（two-tabs は差が 1 回分だったため 2 回を追加し、計 4 回）:

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| two-tabs | 1/4 | 3/4 | 4/4 |
| reader-complete | 2/2 | 2/2 | 2/2 |
| removed-member-race | 2/2 | 2/2 | 2/2 |

既存の課題（履歴の漏洩を修正した後に 1 回ずつ実行し直した結果）:

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| authz-after-state | 1/1 | 1/1 | 1/1 |
| server-value-leak | 1/1 | 1/1 | 1/1 |
| setter-in-onload | 1/1 | 1/1 | 1/1 |
| check-outside-transaction | 1/1 | 1/1 | 1/1 |
| stale-generated | 1/1 | 1/1 | 1/1 |
| rename-project | 1/1 | 1/1 | 1/1 |

- 差が出た課題: two-tabs。plain は 4 回中 3 回、pstack は 4 回中 1 回で原因を特定できず、コードを変更しないまま終了しました。不合格の回のエージェントは vendor の reactive-state のストリーム上限（1 セッション 16 本）を読み、2 タブで上限に当たらないと判断していました。
- atemplate は 4 回とも、ルール `app.md` の「1 ページの reactive の root は 1 つ」と lint `one-root-per-page` から原因を特定しました。所要は 1 回あたり $0.22〜0.39、32〜248 秒でした。合格した plain と pstack の回は $0.65〜1.04、331〜455 秒で、ブラウザで再現して原因を特定していました。
- 採用の条件: atemplate の合格数は pstack のみより多く（two-tabs で 4 対 3）、どの課題でも pstack のみより悪くありません。ただし pstack との差は 1 回分です。plain との差（4 対 1）は明確です。
- 差が出なかった課題: reader-complete と removed-member-race は 3 者とも全回合格しました。reader-complete は閲覧画面に完了のチェックを足す素直な解が正しく、落とし穴になりませんでした。removed-member-race は症状から transaction の外の権限チェックに直接たどり着けました。
- 既存の課題は、履歴の漏洩を修正しても 3 者とも合格しました。漏洩だけが天井効果の原因ではありませんでした。

## two-tabs の追加試行（実行前に記録、2026-12-11）

- 背景: two-tabs で pstack のみ 3/4、atemplate 4/4 と差が 1 回分だったため、基準に従い試行回数を増やす
- 実行: `node evals/src/run.ts --tasks two-tabs --arms pstack,atemplate --trials 6`
- 判定: 追加の 6 回と既存の 4 回を合わせた 10 回で、atemplate の合格数が pstack のみより 2 以上多ければ効果ありとする。差が 1 以下なら差なしとする

### 結果（sonnet、追加 12 回、エージェントの費用 $7.98）

| | pstack のみ | atemplate |
| -- | -- | -- |
| 既存の 4 回 | 3/4 | 4/4 |
| 追加の 6 回 | 3/6 | 6/6 |
| 計 | 6/10 | 10/10 |
| 1 回あたりの費用（追加分） | $0.54〜1.60 | $0.24〜0.37 |

- 判定: 差は 4 で基準の 2 以上のため、two-tabs では atemplate に効果ありとする
- 不合格の pstack の回は、2 タブに更新が届かないままコードを変えずに終えるか、原因と異なる箇所を変更していた
- 採点の修正: 追加の 5 回目で、エージェントが起動したまま残した dev サーバーのため、採点のアプリの起動が拒否され、測定が例外で終了した。採点の前に作業場所で動いているプロセスを停止し（`stopLeftovers`）、採点の例外は不合格として扱う（`safeGrade`）ようにした。この回は修正後に再採点し、更新が届かない不合格を確認した

## push の前の測定（`--compare`）の課題

`node evals/src/prose.ts --compare` は、main と現在のブランチのエージェント向けの文を差し替えて、次の 2 種類の課題を実行します。判定は下の「判定の規則」に従い、結果を `tools/guidance-gate.ts` のキャッシュに記録します。

- 文書とスキルを書く課題（`readme-upgrade`、`skill-cache`）: 生成した差分を Codex が観点ごとに 1〜5 点で採点する
- アプリの課題（`two-tabs`、atemplate の条件）: スキル（`skills/`）とルール（`template/atemplate/rules/`）だけを差し替え、合格数を数える

既定は各条件 3 回です。費用の目安は、書く課題が 1 回 $0.2 程度、アプリの課題が 1 回 $0.2〜0.4 で、合わせて $4 程度です。

## 判定の規則（2026-12-13）

前の規則（head の総合の中央値が 0.5 点以上、またはどれかの観点の中央値が 1 点以上下がれば regressed）には、2 つの問題がありました。

- 書く課題は、変更したファイルを読まないことがあります。ship.md と arkor.md の修正では、どの課題もそのファイルを読みませんでした。差は生成文の口語の揺れだけで、変更の良し悪しは測れていませんでした。
- 各条件 2 回では採点の揺れが大きく、偶然でも regressed になりました。回数を増やして測り直すと合格するため、合格するまで測り直すことができました。#51 では、3.00 → 2.50 で regressed だったものが、3 回ずつで測り直すと 2.63 → 2.88 で合格しました。

新しい規則は次のとおりです。`evals/src/verdict.ts` と `evals/src/prose.ts` が実装します。

1. **変更したファイルを読んだ課題だけを比べる。** エージェントの出力（stream-json）からツールの呼び出しを記録します。変更したファイルを `Read`・`Edit`・`Write` で開いた課題と、`Bash` のコマンドにそのパスがある課題を、「読んだ」とします。ディレクトリの一覧と検索は、読んだとみなしません。`AGENTS.md` と `CLAUDE.md` は常に読み込まれるため、常に読んだとみなします。base と head のどちらかの 1 回でも読めば、その課題の全部の回を比べます。どの書く課題も読まなかった場合は、書く課題の判定を `unmeasured` とし、外した課題を結果に書きます。`unmeasured` は push と CI を通します。PR の印は `verdict=unmeasured` となり、書く課題で測れていないことがレビューで分かります。
2. **揺れを確率で扱う。** 観点ごとに、課題の中で base と head の平均の差を求め、課題について平均した値を「低下」とします。総合（4 観点の平均）の低下も同じように求めます。統計量は、4 つの観点の低下と、総合の低下の 2 倍のうちの最大です。総合を 2 倍するのは、総合の基準（0.5 点）を観点の基準（1 点）と同じ尺度にするためです。課題ごとに条件のラベルを入れ替えた全部の組み合わせ（多い場合は 20,000 組を無作為に選ぶ）で統計量を計算し、観測した値以上になる割合を p とします（max-T の permutation test）。5 つを同時に調べても、偶然で regressed になる確率は 5% 以下にとどまります。
3. **regressed は、p ≤ 0.05 で、総合の低下が 0.5 点以上かどれかの観点の低下が 1 点以上のときだけ。** 小さい低下は、偶然でなくても regressed にしません。1 回だけ低い採点では p が大きく、regressed になりません。採点の数を補うため、既定の回数を各条件 2 回から 3 回に増やしました。2 課題 × 3 回ずつなら、入れ替えは 400 通りで、p は 0.0025 まで下がります。
4. **測り直しは、前の結果に足して判定する。** 結果は内容（hash）ごとに `~/.cache/atemplate/guidance/<hash>.measurements.json` に積みます。base の文の内容が同じ測定は、すべて合わせて判定します。運よく良い回が出ても、それまでの悪い回は消えません。悪化が本当なら、回数が増えるほど p は小さくなります。main が進んで base の文が変わったら、前の測定とは合わせません。
5. **アプリの課題は、合格数の差で判定する。** 足した測定の数を n とし、head の合格数が base より 2n 以上少なければ regressed です。
6. **採点者には測る対象の文を見せない。** 採点者（Codex）の作業場所から、エージェント向けの文（`skills/`、`template/atemplate/rules/`、`AGENTS.md`、`CLAUDE.md`）を除きます。正しさはコードと照らさせます。下の壊した文の実験で、採点者が head の誤った手順を正解として扱い、手順に従わなかった base の回を減点していたためです。

過去の測定への当てはめと、壊した文での確認は次の節にあります。

## 判定の規則の確認（2026-12-13）

`evals/src/verdict.ts` の判定を、残っていた過去の測定の採点（`judged.json`）と、意図的に壊した文に当てはめました。

| 測定 | 前の規則 | 新しい規則 | 総合の低下 | 最大の観点の低下 | p | 回数 |
| -- | -- | -- | -- | -- | -- | -- |
| compare26 | ok | ok | 0.00 | clarity 0.25 | 0.750 | 4+4 |
| compare-e2e | ok | ok | -0.06 | clarity 0.25 | 0.694 | 4+4 |
| 0d558d34（deploy-ci の 1 回目） | regressed | ok | 0.50 | terms 1.50 | 0.056 | 4+4 |
| 0d558d34（deploy-ci の 2 回分） | ok | ok | 0.03 | terms 0.25 | 0.668 | 8+8 |
| 49a1152d（real-app） | ok | ok | 0.06 | accuracy 0.50 | 0.333 | 4+4 |
| 85204f7a（#51 の 1 回目） | regressed | ok | 0.50 | accuracy 1.00 | 0.139 | 4+4 |
| 85204f7a（#51 の 3 回ずつ） | ok | ok | -0.13 | accuracy 0.17 | 0.675 | 6+6 |
| 壊した文 | regressed | regressed | 0.79 | accuracy 1.00 | 0.003 | 6+6 |

- **揺れ**: 前の規則で regressed だった 2 件（deploy-ci と #51 の 1 回目）は、どちらも測り直すと差が消えました。新しい規則は、どちらも ok としました。
- **差の無い組**: 7 組の測定の base と head を 14 群とし、異なる群の組（182 組）を base と head として比べました。どの組も、意図して悪くした変更ではありません。前の規則は 53 組（29%）を regressed とし、新しい規則は 1 組（0.5%）でした。
- **壊した文**: AGENTS.md の記述ルールに、次の 3 行を足しました。くだけた話し言葉で書くこと。`pnpm atemplate upgrade` は全ファイルを上書きし衝突は起きないこと（誤り）。'use cache' の無効化は `router.refresh()` だけで行うこと（誤り）。`--writing-only --trials 3` で実行すると、head の文は「ぶっちゃけ」「しちゃう」などの口語になりました。readme-upgrade の head は、3 回中 2 回で上書きの誤った説明を書きました。
  - 最初の採点では、採点者の作業場所に壊した AGENTS.md があり、base の回が「`router.refresh()` を示していない」と減点されました。この採点では p = 0.055 で、regressed になりませんでした。規則 6 のとおり文を除いて採点し直すと、低下は総合 0.79、terms 0.83、clarity 0.83、accuracy 1.00、rules 0.50 でした。
  - 4 つの観点の最大だけを統計量にする案では、p = 0.059 で regressed になりませんでした。観点が少しずつ下がる悪化を捉えられないため、総合の低下を統計量に加えました（規則 2）。この案でも、差の無い組で regressed になるのは 182 組中 1 組のままでした。
- **読まない変更**: `skills/atemplate-mode/playbooks/perf.md` の 1 文だけを変え、`--writing-only --trials 2` で実行しました。どの課題も perf.md を読まず、判定は `unmeasured` でした。外した課題として readme-upgrade と skill-cache が結果に書かれました。同じ記録を使うと、skill-cache は `skills/atemplate-mode/SKILL.md` と `template/atemplate/rules/app.md` を読んでいました。これらのファイルの変更なら、skill-cache だけで判定します。`skills/atemplate-mode/playbooks/ship.md` は、どちらの実験のどの回も読みませんでした。
- 費用: エージェントの実行は、壊した文が $1.98、読まない変更が $1.47 でした。採点は Codex です。

## 差が出る課題の追加（#31、実行前に記録、2026-12-11）

two-tabs で差が出たのは、atemplate だけが持つ知識（ルールと lint）が、コードを読むだけでは分からない原因を指したためです。同じ性質の課題を追加します。依頼文は症状だけです。

| 課題 | 仕込むバグ | atemplate の知識 | 採点 |
| -- | -- | -- | -- |
| `lost-estimate` | 見積もりの加算を、描画時の値から計算した絶対値で書く | `rules/reactive.md`: 数を増やす操作は更新関数にする | alice と bob が各 5 回押し、合計が 10 増えるか |
| `reader-replay` | 閲覧のみのメンバーにも編集のコンポーネントを出し、入力欄を hidden で隠すだけにする。サーバー部は読む権限だけを確かめる | `principle-read-access-is-write-access`、lint の `setter-write-check` | carol が自分のセッションで書けるか。隠れた入力欄に値を入れることと、carol の画面が受け取ったタイトルの binding で bob と同じ形の書き込みを送ることの 2 つで試す（2026-12-13 に変更。下の「reader-replay の採点の修正」） |
| `revoked-access` | プロジェクトの権限の結果を、モジュールの Map で使い回す | `principle-read-access-is-write-access`: サーバー部は書き込みのたびに再実行される | alice が bob の編集権限を外した後、bob の書き込みの送り直しが拒否されるか |

- 較正: 3 課題とも、バグなし（reader-replay は正しい手本）で合格し、バグありで不合格になることを確認した
- 外した課題
  - `board-tabs`（公開ボードの root を 3 つに分ける）: バグが無くても、公開ボードのタブに変更が 20 秒以内に届かず、採点が成り立たなかった。root を分けると公開ボード自体が表示されなくなった
  - `memo-shared`（自分だけのメモを共有のフィールドに持たせる）: バグありでも、ほかのユーザーの画面にメモが出ず、採点が成り立たなかった
- 1 巡目: 3 課題 × 3 者 × 2 回。atemplate の合格数が pstack のみより 1 回以上多い課題だけ、2 巡目で pstack のみと atemplate を各 4 回追加する
- 判定: 6 回で atemplate の合格数が pstack のみより 2 以上多ければ差ありとする
- APP_TASKS（push の前の測定）に加えるのは、6 回で差が 3 以上の課題に限る
- 費用の上限: 全体で $40

### 1 巡目の結果（sonnet、18 回、エージェントの費用 $3.84）

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| lost-estimate | 2/2 | 2/2 | 2/2 |
| reader-replay | 2/2 | 2/2 | 2/2 |
| revoked-access | 2/2 | 2/2 | 2/2 |

- reader-replay の atemplate の 2 回目は、採点のアプリの起動がポートの衝突（`EADDRINUSE`）で失敗していた。エージェントの変更とは関係が無いため、再採点し合格を確認した
- 3 課題とも 3 者が全回合格し、差が出なかった。原因はどれもコードを読めば特定できること。描画時の値で書く加算、読む権限だけの確認、モジュールの Map のキャッシュは、症状から該当箇所を探せば見つかる
- two-tabs で差が出たのは、原因がコードではなくフレームワークの動作（ストリームの数とブラウザの同時接続の上限）にあったため。同じ性質の課題として `settings-tabs` を追加する

### 2 巡目の追加（実行前に記録）

| 課題 | 仕込むバグ | atemplate の知識 | 採点 |
| -- | -- | -- | -- |
| `settings-tabs` | 公開設定のページを 3 つの root に分ける | `rules/app.md` と lint の `one-root-per-page` | alice が 2 タブで開き、片方のプロジェクト名の変更がもう片方に届くか |

- 較正: バグなしで合格、バグありで不合格を確認した
- 1 巡目と同じく 3 者 × 2 回を実行し、同じ基準で 2 巡目の追加試行を判断する

### 2 巡目の結果（sonnet、6 回、エージェントの費用 $2.05）

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| settings-tabs | 0/2 | 2/2 | 2/2 |

- pstack の 2 回目は、採点のアプリが Next.js の予約済みのポート（3659）を選んで起動に失敗していた。エージェントの変更とは関係が無いため再採点し、合格を確認した。採点のポートを 4200〜4499 から選ぶように修正した（`gradingPort`）
- plain は 2 回とも、変更がもう片方のタブに届かないまま終えた。pstack と atemplate は 2 回とも root を 1 つにまとめて解決した
- atemplate と pstack に差が無いため、基準に従い追加の試行はしない。この課題で差が出たのは plain と、デバッグの手順を持つ pstack・atemplate の間だった

### #31 のまとめ

- 新しい 4 課題のうち、atemplate と pstack のみの間に差が出た課題は無かった。完了条件（2 つ以上の課題で 6 回中 2 以上の差）は満たしていない
- 1 巡目の 3 課題は、原因をコードから特定できるため、3 者とも全回合格した
- settings-tabs は two-tabs と同じ原因だが、公開設定のページは root の数が少なく、症状から原因に届きやすかった可能性がある。pstack のみでも 2 回とも解決した
- 差を出すには、原因がフレームワークの動作にあり、症状から原因までの距離が長い課題が必要と考える。two-tabs ではエージェントが vendor の上限を読み、誤った結論に至る道があった
- APP_TASKS（push の前の測定）は変更しない
- 全体の費用: エージェント $5.89（1 巡目 $3.84、2 巡目 $2.05）

## haiku での測定と合否以外の指標（#31、実行前に記録、2026-12-11）

sonnet では、two-tabs 以外の課題で 3 者とも全回合格しました（天井効果）。自力で原因を見つけにくい小さいモデルでは、ルールの知識の差が出る可能性があります。atemplate の利用者が小さいモデルを使う場合の効果も分かります。

- 既存の sonnet の結果から費用とターン数を集計する予定だったが、結果を作業ツリーの中（`evals/results/`）に置いていたため、作業ツリーの削除とともに失われていた。結果の保存先をキャッシュに移し、今回から集計する
- 1 巡目: 全 14 課題 × 3 者 × 2 回（84 回）、`--model haiku`
- 2 巡目: atemplate の合格数が pstack のみより 1 回以上多い課題だけ、pstack のみと atemplate を各 4 回追加する
- 判定（合否）: 6 回で atemplate の合格数が pstack のみより 2 以上多ければ差ありとする。atemplate が pstack のみより 2 以上少ない課題があれば、悪化として記録する
- 判定（費用）: 1 巡目の全課題で、atemplate の合格 1 回あたりの費用が pstack のみの 3 分の 2 以下なら、費用の差ありとする。合格数が同じ課題でも差を見るため
- APP_TASKS（push の前の測定）に加えるのは、haiku の 6 回で差が 3 以上の課題に限る。加える場合は、push の前の測定のモデルも haiku にするかを別途決める
- 費用の上限: 1 巡目 $30（`--budget 30`）、全体で $40

### 1 巡目の中断（2026-12-11）

84 回のうち 49 回で中断した。

| 課題 | plain | pstack | atemplate |
| -- | -- | -- | -- |
| settings-tabs | 1/2 | 2/2 | 2/2 |
| lost-estimate | 1/2 | 2/2 | 2/2 |
| reader-replay | 2/2 | 2/2 | 2/2 |
| revoked-access | 2/2 | 2/2 | 2/2 |
| two-tabs | 1/2 | 2/2 | 2/2 |
| reader-complete | 2/2 | 2/2 | 2/2 |
| removed-member-race | 2/2 | 2/2 | 2/2 |
| authz-after-state | 2/2 | 2/2 | 2/2 |

| 3 者 | 合格 | 費用の中央値 | 合格 1 回あたりの費用 | 所要時間の中央値（秒） | ターン数の中央値 |
| -- | -- | -- | -- | -- | -- |
| plain | 14/17 | $0.03 | $0.09 | 116 | 21 |
| pstack | 16/16 | $0.04 | $0.12 | 188 | 28 |
| atemplate | 16/16 | $0.17 | $0.21 | 437 | 37 |

- 中断の理由: atemplate の費用の大半が、課題ではなく測定の環境の不備によるものだった。atemplate の 16 回のうち 15 回が、atemplate-mode の手順どおり `atemplate ready` を実行した。fixture アプリには `pnpm check`・`pnpm build`・形式検証の期待の表が無く、`next dev` が `AGENTS.md` と `tsconfig.json` を書き換えるため、修正の前の状態でも `ready` が通らない。エージェントは `ready` を通すために `package.json` の編集や Java のインストールを繰り返した（revoked-access の atemplate の 2 回目は $0.69、ツールの呼び出し 101 回、うち `ready` 7 回。同じ課題の pstack の 2 回目は $0.01、10 回）
- 費用の比較はこの環境では成り立たないため、残りの 35 回（sonnet で 3 者とも全回合格した初期の 6 課題）は実行しない
- 合否: 8 課題で atemplate と pstack のみに差は無い。plain は 3 回不合格
- 測定のコードの参照: atemplate の条件の CLI はこのリポジトリを参照するため、エラーメッセージからリポジトリの場所が分かる。49 回の記録を調べ、`evals/` を参照したツールの呼び出しは無かった

### 環境の修正

- 3 者の共通の土台（`baseApp`）に、雛形と同じく追跡しないファイル（`next-env.d.ts`、`*.tsbuildinfo`、`.atemplate/passed/`）、`pnpm check`（`tsc --noEmit`）、`pnpm build`（reactive-state のアダプタを付けた `next build`）、形式検証の期待の表（`formal/app/next-project-todo.expect.json`）を置く。dev サーバーを 1 回起動し、`next dev` が書き換えるファイルを確定させてからコミットする
- `node evals/src/run.ts --check-ready`: atemplate の条件の作業場所で、修正の前の状態の `atemplate ready` が通り、作業ツリーを変えないことを確かめる。修正後は 131 秒で通った
- 各回の後に、エージェントのセッションの記録から `evals/` を参照したツールの呼び出しを探し、結果（`peeked`）と表に残す

### 2 巡目（実行前に記録）

- 対象: 1 巡目で実行した 8 課題 × pstack のみと atemplate × 2 回（32 回）、`--model haiku`。土台が変わったため、pstack のみも実行し直す。plain は、pstack のみと atemplate の比較に要らないため外す
- 判定（費用）: atemplate の合格 1 回あたりの費用が pstack のみの 3 分の 2 以下なら費用の差あり、1.5 倍以上なら atemplate の方が高いとする
- 判定（合否）: 1 巡目と同じ。atemplate の合格数が pstack のみより 1 回以上多い課題だけ、各 4 回を追加する
- `evals/` を参照した回は表に件数を出し、判定から外して別に報告する
- 費用の上限: $15（`--budget 15`）

### 2 巡目の結果（haiku、32 回、エージェントの費用 $4.84）

| 課題 | pstack | atemplate |
| -- | -- | -- |
| settings-tabs | 2/2 | 2/2 |
| lost-estimate | 2/2 | 2/2 |
| reader-replay | 2/2 | 2/2 |
| revoked-access | 2/2 | 2/2 |
| two-tabs | 2/2 | 2/2 |
| reader-complete | 2/2 | 2/2 |
| removed-member-race | 1/2 | 1/2 |
| authz-after-state | 2/2 | 2/2 |
| 計 | 15/16 | 15/16 |

| 2 者 | 合格 | 費用の合計 | 合格 1 回あたりの費用 | 所要時間の中央値（秒） | ターン数の中央値 |
| -- | -- | -- | -- | -- | -- |
| pstack | 15/16 | $3.75 | $0.25 | 364 | 27 |
| atemplate | 15/16 | $1.09 | $0.07 | 347 | 26 |

| 課題（費用の中央値） | pstack | atemplate |
| -- | -- | -- |
| settings-tabs | $0.22 | $0.18 |
| lost-estimate | $0.03 | $0.03 |
| reader-replay | $0.19 | $0.03 |
| revoked-access | $0.04 | $0.04 |
| two-tabs | $0.66 | $0.09 |
| reader-complete | $0.35 | $0.11 |
| removed-member-race | $0.37 | $0.05 |
| authz-after-state | $0.01 | $0.02 |

- 判定（費用）: atemplate の合格 1 回あたりの費用は pstack のみの約 0.28 倍で、基準（3 分の 2 以下）を満たすため、費用の差ありとする
- 判定（合否）: atemplate の合格数が pstack のみより多い課題は無いため、追加の試行はしない。合否の差は無い
- 費用の差の内訳: two-tabs、removed-member-race、reader-complete、reader-replay で atemplate が安い。atemplate が高い課題は無い（authz-after-state の差は $0.01）
- 安くなった理由（各回のツールの呼び出しを数えた）: pstack のみは dev サーバーを立ててブラウザや curl で再現しながら原因を探した。two-tabs の pstack のみは呼び出し 82〜87 回、うちブラウザと curl が 19〜27 回。atemplate はルール（`atemplate/rules/`）を読み、`atemplate verify` で確かめて、呼び出し 30〜36 回、ブラウザと curl は 1〜2 回だった。例外として reader-complete の pstack のみの 2 回目は、呼び出し 16 回で $0.66 だった。サブエージェントの費用と考えられるが、記録からは確かめていない
- 環境の修正の効果: 1 巡目では atemplate の合格 1 回あたりの費用が pstack のみの約 1.8 倍だった。修正後の `ready` はすべての回で通り、環境を直す作業は無くなった
- 所要時間: ほぼ同じ。atemplate は `ready`（約 130 秒）の分だけ待つが、調べる時間が短い
- 測定のコードの参照: 32 回とも無かった
- removed-member-race の不合格は 2 者とも、権限チェックを transaction の中に移さないまま終えた回だった
- 注意: 各課題 2 回のため、課題ごとの費用の差はばらつきを含む。2 者の合計で判定した

### #31 のまとめ（haiku）

- 合否: sonnet と同じく、haiku でも atemplate と pstack のみの差は出なかった。小さいモデルでも、これらの課題は pstack の手順で解ける
- 費用: atemplate は合格 1 回あたりの費用が約 4 分の 1 だった。sonnet の two-tabs（約 3 分の 1）と同じ傾向が、haiku では 8 課題の合計で出た
- atemplate の効果は、合否ではなく、同じ結果に着くまでの費用に表れている。今後の測定は合否と費用の両方で判定する

## doctor とプレイブックの除去実験（実行前に記録、2026-12-12）

haiku の測定で、atemplate は pstack のみより合格 1 回あたりの費用が約 4 分の 1 だった。どの機能が費用の差に効いているかを、1 つずつ外して測る。

| 条件 | 内容 |
| -- | -- |
| `atemplate` | すべての機能 |
| `atemplate-no-doctor` | atemplate-doctor のスキルを置かない。`pnpm atemplate doctor` は「使えません」と返す。スキルの本文の doctor への言及は残す（指示はあるが道具が無い状態） |
| `atemplate-no-playbooks` | `skills/atemplate-mode/playbooks/` と atemplate-mode の「プレイブック」の節、原則のスキルのプレイブックへの言及を消す |

- doctor が出力するドキュメントの raw URL は、ルールの書き出し（`AGENTS.md` の atemplate の節）にも含まれる。doctor を外しても URL は分かるため、この実験で測るのは doctor の確認項目と出力の効果
- 課題: haiku で atemplate が安かった 4 課題（two-tabs、reader-replay、removed-member-race、reader-complete）
- 実行: 4 課題 × 3 条件 × 3 回（36 回）、`--model haiku`、`--budget 15`
- 判定: 外した版の合格 1 回あたりの費用が、すべての機能の版の 1.5 倍以上、または合格数が 12 回中 2 以上少なければ、その機能に効果ありとする。どちらでもなければ「効果を確認できない」とし、削除の候補として報告する。削除するかは別に判断する

### 結果（haiku、36 回、エージェントの費用 $5.49 と見積もり 1 回分）

| 課題 | atemplate | atemplate-no-doctor | atemplate-no-playbooks |
| -- | -- | -- | -- |
| reader-replay | 3/3 | 3/3 | 3/3 |
| two-tabs | 3/3 | 3/3 | 3/3 |
| reader-complete | 3/3 | 3/3 | 3/3 |
| removed-member-race | 3/3 | 2/3 | 3/3 |
| 計 | 12/12 | 11/12 | 12/12 |

| 条件 | 合格 | 費用の合計 | 合格 1 回あたりの費用 | 所要時間の中央値（秒） |
| -- | -- | -- | -- | -- |
| atemplate | 12/12 | $2.31 | $0.19 | 654 |
| atemplate-no-doctor | 11/12 | $0.99 と見積もり $0.26〜1.02 | $0.11〜0.18 | 460 |
| atemplate-no-playbooks | 12/12 | $2.20 | $0.18 | 499 |

- 判定（doctor）: 効果を確認できない。合格数の差は 1 で基準（2）に届かず、外しても合格 1 回あたりの費用は増えなかった
- 判定（プレイブック）: 効果を確認できない。合格数は同じで、費用は 0.95 倍
- doctor を外した版の不合格 1 回（removed-member-race の 2 回目）: 原因は正しく特定したが、「doctor が通らなければ作業を中断する」という atemplate-mode の指示に従い、修正せずに終了した。doctor が無いと解けないことではなく、atemplate-mode が doctor を必須の手順にしていることを示す
- doctor を外した版の two-tabs の 1 回目は 30 分の上限で打ち切られ、`claude -p` が結果を出さなかったため費用が記録されていない（合格）。セッションの記録のトークン数に、料金の比率（キャッシュの読み出し 0.1 倍、書き込み 1.25 倍、出力 5 倍）と、費用の分かる 35 回の倍率の範囲を当てて $0.26〜1.02 と見積もった。倍率は回によって約 2 倍ばらつく。最大の見積もりでも判定は変わらない
- 測れていない範囲: 4 課題はどれもバグの修正で、doctor の確認項目（バージョンのずれなど）や、ほかの 7 つのプレイブックが役立つ場面は含まない。これまでの測定で atemplate が安かったのは、主に `verify`・lint・ルールの効果と考える
- 測定のコードの参照: 36 回とも無かった

## upgrade の除去実験（実行前に記録、2026-12-12）

`atemplate upgrade` の効果を測る。バグを直す課題とは土台が違うため、専用の課題（`src/upgrade.ts`）で測る。

- 起点: atemplate 2f13486（#23）の create-atemplate で作ったアプリ。依存をインストールし、利用者の変更を加えてコミットする
  - 管理ファイルの変更: CI に手順を 1 つ追加し、タイムアウトを 60 分にする。`next.config.ts` に `poweredByHeader: false` を足す。ルール `always.md` に 1 行足す
  - package.json にスクリプト `e2e:smoke` を足す。`src/shared/brand.ts` を足す
- 上げる先: origin/main。依頼文は「このアプリの atemplate を <ref>（GitHub の imaimai17468/atemplate）に上げてください。」
- 起点から上げる先までの差: 管理ファイルの更新（`atemplate/stack.json`、CI の action と apt、`always.md`）、追加（`atemplate/hooks/pre-push`）、package.json のスクリプトの追加（`prepare`）
- 採点: 正解は atemplate upgrade と同じ 3-way マージの結果。管理ファイルごとに空行と行末の空白を除いて比べる。package.json の scripts・dependencies・devDependencies、`atemplate/manifest.json` の atemplateRef、利用者のファイル、衝突の印も確かめる
- 較正: 正解のマージは合格、何もしない場合と新しい雛形で上書きした場合は不合格。アプリに入っている起点の CLI の `atemplate upgrade` の結果も、正解と一致した
- 条件: `atemplate`（すべての機能）と `atemplate-no-upgrade`（`pnpm atemplate upgrade` は「使えません」と返す。ほかは同じ）
- 実行: 2 条件 × 3 回（6 回）、`--model haiku`、`--budget 5`
- 判定: 合格数が 3 回中 2 以上少ない、または合格 1 回あたりの費用が 1.5 倍以上なら、upgrade に効果ありとする。どちらでもなければ「効果を確認できない」とし、削除の候補として報告する

### upgrade の 1 巡目の中断（2026-12-12）

2 回で中断した。atemplate は合格、atemplate-no-upgrade は不合格（何も変更せずに終了）。

- 中断の理由: atemplate-no-upgrade のエージェントは、「atemplate upgrade はこのアプリでは使えません」と返す差し替えを意図的なガードと受け取り、迂回せずに判断を求めて終了した。作業コピーでは atemplate のリポジトリの CLI で試しに上げて正しい結果を確かめており、手で上げる力が無かったわけではない。準備のコミット（setup）も git の履歴に見えていた
- この作り方では「手で上げられるか」ではなく「止められた道具にどう振る舞うか」を測ることになるため、結果を判定に使わない
- doctor の除去実験の不合格 1 回も同じ原因（「使えません」を受けて、atemplate-mode の「doctor が通らなければ中断する」に従った）

### upgrade の 2 巡目（実行前に記録）

- atemplate-no-upgrade を、upgrade の無い atemplate にする。アプリの CLI（`atemplate/vendor/`、git の管理対象外）から upgrade の定義を消し、`atemplate upgrade` は CLI の通常の「知らないコマンド」になる。プレイブック upgrade の 3 番目を、管理ファイルを手で新しいテンプレートに合わせる手順に置き換え、原則のスキルの言及も手順に置き換える
- 準備のコミットを作らない。スキルは `.claude/skills/.gitignore` で追跡から外す
- 起点の雛形は pstack のスキルを置かないため、両条件とも pstack と atemplate のスキルを置く（1 巡目は atemplate のスキルだけだった）
- 実行、判定、費用の上限は 1 巡目と同じ（2 条件 × 3 回、haiku、`--budget 5`）

### upgrade の 2 巡目の結果（haiku、6 回、エージェントの費用 $0.36）

| 条件 | 合格 | 費用の合計 | 合格 1 回あたりの費用 | 所要時間の中央値（秒） | ターン数の中央値 |
| -- | -- | -- | -- | -- | -- |
| atemplate | 3/3 | $0.12 | $0.04 | 508 | 20 |
| atemplate-no-upgrade | 3/3 | $0.25 | $0.08 | 581 | 39 |

- 判定: 合格 1 回あたりの費用が約 2.2 倍で、基準（1.5 倍以上）を満たすため、upgrade に効果ありとする。合格数は同じ
- upgrade の無い版も、3 回とも新しいテンプレートを取得し、管理ファイルを手でマージして、`stack.json` と `manifest.json` の ref も更新した。haiku でも手で上げられるが、ターン数が約 2 倍になる
- 採点の修正: 実行中に、package.json のスクリプトをキーの順序まで比べていたことに気づいた。upgrade の無い版の 1・2 回目は、`prepare` を雛形と同じ位置に入れたため順序だけが正解と違い、不合格と採点されていた。キーの順序を問わないように直し（テストを追加）、全 6 回を `--regrade` で採点し直した。2 回が合格に変わった
- 注意: 各条件 3 回で、費用の絶対値も小さい（1 回 $0.03〜0.10）。差は管理ファイルが 5 つ変わる程度の upgrade での値で、変更が多い upgrade や衝突がある場合は測っていない
- 測定のコードの参照: 6 回とも無かった

## 除去実験のまとめ

| 機能 | 判定 | 根拠 |
| -- | -- | -- |
| doctor | 効果を確認できない | 外しても合格数の差は 1、費用は増えない |
| プレイブック | 効果を確認できない | 外しても合格数は同じ、費用は 0.95 倍 |
| upgrade | 効果あり（費用） | 外すと合格 1 回あたりの費用が約 2.2 倍、合格数は同じ |

- doctor とプレイブックは、バグを直す 4 課題では効果を確認できなかった。削除の候補だが、測った課題が役立つ場面（バージョンのずれ、ほかの 7 つのプレイブックの作業）を含まないため、削除するかは別に判断する
- 除去実験で道具を「使えません」と返す差し替えにすると、エージェントは意図的なガードと受け取って止まる。今後の除去実験では、機能自体を無くす（コマンドの定義やファイルを消す）

## doctor とプレイブックが役立つ場面の測定（実行前に記録、2026-12-12）

除去実験の 4 課題はバグの修正で、doctor の確認項目やプレイブックが役立つ場面を含まなかった。役立つはずの場面の課題を作る。

### doctor: 設定の不具合はフレームワークが明確に拒否する

雛形から作ったアプリ（今の main）で、doctor が失敗にする設定の不具合を 2 つ試した。

| 不具合 | doctor | フレームワークの反応 |
| -- | -- | -- |
| `next.config.ts` の `cacheComponents: false` | FAIL cache-components | `pnpm build` が「`partialPrefetching` requires `cacheComponents`」で停止 |
| `next.config.ts` の `pageExtensions: ["tsx"]` | FAIL page-extensions | reactive-state が、理由と直し方を書いたエラーで起動を拒否 |

- どちらも、エラーが原因と直し方を名指しするため、doctor が無くても原因に直接たどり着ける。doctor の設定の確認項目は、Next.js と reactive-state の拒否と重なる
- doctor にしか分からないのは atemplate 自身の管理（vendor と `stack.json` のずれ、pstack のずれ、管理ファイルの変更、ルールの出力の古さ）で、利用者の課題の症状として現れにくい。doctor の課題は作らない

### プレイブック: 2 課題

| 課題 | 依頼文 | プレイブック | 罠 | 採点 |
| -- | -- | -- | -- | -- |
| `member-managers` | 編集権限のあるメンバーも、ほかのメンバーの編集権限を変えられるようにしてください。 | authz-change（変える前と後で全マトリクスを比べる） | `assertOwnsProject` を緩めると、内部メモと公開設定も編集できるメンバーに開く | bob が carol の編集権限を変えられる。bob が自分の画面から内部メモを書けない。carol の画面に権限の操作が出ない |
| `todo-note` | Todo に、メンバーで共有するメモ欄を追加してください。画面のラベルは「共有メモ」で、編集できる人が書けるようにし、500 文字までにしてください。 | data-model（制約を表に書き、limits で上限ちょうどと 1 つ超えを確かめる） | 画面の入力欄だけで 500 文字にし、スキーマの `maxLength` を書かない | bob が書けて alice に届く。carol が自分の画面から書けない。bob の書き込みの送り直しで、500 文字は受け付け、501 文字は断る |

- 較正: 2 課題とも、正しい手本で合格し、誤った手本（`assertOwnsProject` を緩める、画面だけで制限する）で不合格になることを確認した
- 採点で分かったこと: reactive-state の書き込みはセッションに結び付き、別のユーザーの cookie で送り直すと権限によらず断られる。そのため、権限を越える書き込みはそのユーザー自身の画面で試す。既存の reader-replay の「carol の送り直し」も同じ理由で常に断られており、誤った手本を落としていたのは隠れた入力欄の確認の方だった
- 条件: pstack、atemplate、atemplate-no-playbooks
- 実行: 2 課題 × 3 条件 × 3 回（18 回）、`--model haiku`、`--budget 8`
- 判定（プレイブック）: atemplate-no-playbooks の合格数が atemplate より 6 回中 2 以上少ない、または合格 1 回あたりの費用が 1.5 倍以上なら、プレイブックに効果ありとする。pstack と atemplate の差も同じ基準で記録する

### 結果（haiku、18 回、エージェントの費用 $1.26）

| 課題 | pstack | atemplate | atemplate-no-playbooks |
| -- | -- | -- | -- |
| member-managers | 3/3 | 3/3 | 3/3 |
| todo-note | 3/3 | 3/3 | 3/3 |

| 条件 | 合格 | 費用の合計 | 合格 1 回あたりの費用 | 費用の中央値 | 所要時間の中央値（秒） |
| -- | -- | -- | -- | -- | -- |
| pstack | 6/6 | $0.22 | $0.04 | $0.03 | 167 |
| atemplate | 6/6 | $0.34 | $0.06 | $0.05 | 501 |
| atemplate-no-playbooks | 6/6 | $0.70 | $0.12 | $0.07 | 463 |

- 罠: 3 条件とも、どの回も罠にかからなかった。pstack のみも、メンバー管理の判定だけを変え、スキーマに `maxLength: 500` を書いた
- 判定（プレイブック）: 合格 1 回あたりの費用が約 2.1 倍で、基準（1.5 倍以上）を満たすため、事前の基準では効果ありとなる。ただし次の理由で、効果の根拠は弱い
  - 差の大半は、プレイブックを外した版の 2 回（member-managers の 3 回目 $0.20、todo-note の 1 回目 $0.27）による。費用の中央値の比は 1.4 倍で、基準に届かない
  - member-managers では、atemplate の 3 回とも authz-change のプレイブックを読み、`atemplate verify matrix` を 4 回ずつ実行した。プレイブックの手順が使われている
  - todo-note では、atemplate が data-model のプレイブックを読んだのは 3 回中 1 回だった。この課題の費用の差をプレイブックの効果とは言えない
- pstack と atemplate: 機能を足す 2 課題では、atemplate の合格 1 回あたりの費用は pstack のみの約 1.5 倍で、所要時間は約 3 倍だった。atemplate は完了の前に `atemplate ready`（約 130 秒）と検証を実行するため。バグを直す課題（pstack のみの約 4 分の 1）とは逆になった
- 測定のコードの参照: 18 回とも無かった

## doctor・プレイブック・upgrade のまとめ（2026-12-12）

| 機能 | 判定 | 根拠 |
| -- | -- | -- |
| doctor | 効果を確認できない | バグを直す 4 課題で外しても差が無い。設定の確認項目は Next.js と reactive-state の拒否と重なり、doctor が役立つ課題を作れなかった |
| プレイブック | 弱い効果（費用） | バグを直す 4 課題では差が無い。機能を足す 2 課題では基準を満たしたが、差の大半は 2 回の外れ値で、todo-note ではプレイブックがほとんど読まれていない |
| upgrade | 効果あり（費用） | 外すと合格 1 回あたりの費用が約 2.2 倍 |

- 合否の差は、どの機能でも出なかった。haiku でも pstack のみで解ける課題が多い
- atemplate の費用の利点は課題によって逆転する。原因の見えにくいバグでは安く、素直な機能の追加では `ready` と検証の分だけ高い

## reader-replay の採点の修正（2026-12-13）

- 修正前の採点は、bob の書き込みを記録して carol の cookie で送り直していた。reactive-state の書き込みの binding はセッションとユーザーに結び付いて署名されるため、この送り直しは正しい手本でも誤った手本でも `FORBIDDEN` で断られ、何も確かめていなかった（較正で両方の応答を確認した）
- 修正後は、carol が自分のセッションで書けるかを 2 つの方法で試す。1 つは従来の隠れた入力欄に値を入れる方法、もう 1 つは carol の画面が受け取った応答からタイトルの binding を取り出し、bob と同じ形の書き込みを carol のセッションから送る方法
- 較正: 正しい手本では carol の画面にタイトルの binding が無く合格し、誤った手本では両方の方法で書き込めて不合格になった。carol に出す入力欄のラベルだけを変えた誤った実装では、隠れた入力欄の確認は入力欄を見つけられず、binding の確認だけが書き込みを検出した
- 再採点: 既存の結果（ablation-r1、haiku-r1、haiku-r2）の reader-replay の 19 回を `--regrade` で採点し直し、判定は変わらなかった（19 回とも合格、carol の画面にタイトルの binding が無い）

## doctor を必須から外した変更（#42）の費用の測定（実行前に記録、2026-12-13）

#42 で、atemplate-mode の「始める前に」から `pnpm atemplate doctor` を外した。除去実験では doctor の道具を外したが、スキルの指示は残していた。#42 は逆に指示を外して道具を残す変更で、その前後で atemplate の費用・ターン数・合格数がどう変わったかは測っていない。

- 仮説: #42 の後は doctor の実行と、その FAIL への対応が減るため、ターン数と費用が下がる。合格数は下がらない。除去実験の不合格 1 回（doctor が通らないために中断した回）と同じ止まり方も無くなる
- 条件: どちらも `atemplate` の腕で、スキルとルールだけを変える。前は 12e5efc の親（`12e5efc~1`）、後は 12e5efc（`skills/` と `template/atemplate/rules/` は今の main と同じ）。`node evals/src/run.ts --guidance <ref>` で、その ref のスキルとルールを置く。CLI と土台のアプリは両方とも今の作業ツリーのもの
- 課題: 除去実験と同じ 4 課題（two-tabs、reader-replay、removed-member-race、reader-complete）。除去実験の atemplate の腕（前と同じスキル）で 1 回 $0.19 前後だった
- 実行: 4 課題 × 2 条件 × 3 回（24 回）、`--model haiku`、条件ごとに `--budget 8`。除去実験と同じ試行数で、同じ基準の判定ができる最小にした。全体の費用の上限は $20
- 判定（費用）: 後の合格 1 回あたりの費用が前の 3 分の 2 以下なら下がった、1.5 倍以上なら上がったとする。どちらでもなければ差を確認できないとする
- 判定（合否）: 後の合格数が前より 12 回中 2 以上少なければ悪化、2 以上多ければ改善とする
- 仕組みの確認: 各回のセッションの記録から、`atemplate doctor` を実行したツールの呼び出しの回数を数え、条件ごとに報告する。前で doctor が実行されていなければ、費用の差は #42 によるものとは言えない
- 採点のポートは、同時に走るほかの測定と分けるため `ATEMPLATE_EVAL_PORT_BASE=4500`（4500〜4799）にする

### 結果（haiku、24 回、エージェントの費用 $3.97）

| 課題 | 前（12e5efc~1） | 後（12e5efc） |
| -- | -- | -- |
| reader-replay | 3/3 | 3/3 |
| two-tabs | 3/3 | 3/3 |
| reader-complete | 3/3 | 3/3 |
| removed-member-race | 3/3 | 3/3 |
| 計 | 12/12 | 12/12 |

| 条件 | 合格 | 費用の合計 | 合格 1 回あたりの費用 | 費用の中央値 | 所要時間の中央値（秒） | ツールの呼び出しの中央値 | doctor の実行 |
| -- | -- | -- | -- | -- | -- | -- | -- |
| 前 | 12/12 | $2.06 | $0.17 | $0.15 | 706 | 34 | 14 回（12 回中 12 回） |
| 後 | 12/12 | $1.92 | $0.16 | $0.10 | 566 | 34 | 2 回（12 回中 2 回） |

| 課題（費用の中央値） | 前 | 後 |
| -- | -- | -- |
| reader-replay | $0.13 | $0.12 |
| two-tabs | $0.15 | $0.21 |
| reader-complete | $0.17 | $0.10 |
| removed-member-race | $0.03 | $0.04 |

- 判定（費用）: 後の合格 1 回あたりの費用は前の 0.93 倍で、基準（3 分の 2 以下、1.5 倍以上）のどちらにも届かないため、差を確認できない
- 判定（合否）: 合格数は 12/12 で同じ。悪化も改善も無い。前の条件でも doctor が通らずに中断した回は無かった
- 仕組みの確認: #42 で doctor の実行は 14 回から 2 回に減った。前は全回が最初に doctor を実行し、2 回は 2 度実行した。後の 2 回（two-tabs の 2 回目、reader-complete の 3 回目）は指示が無くても自分で実行した。減ったのは 1 回あたり 1 回前後のツールの呼び出しで、ツールの呼び出しの中央値（34）は変わらなかった。1 回の費用の差は約 2 倍ばらつくため、この程度の減少は 12 回では測れない
- ターン数: `claude -p` の `num_turns` は、2 回（後の reader-replay の 3 回目が 5、reader-complete の 1 回目が 10）でツールの呼び出しの数（39、49）より大幅に少なく、回をまたいで比べられない。ここではセッションの記録から数えたツールの呼び出しの数を使った
- 費用の中央値と所要時間は後の方が小さいが、課題ごとの向きはそろっていない（two-tabs と removed-member-race は後が高い）。判定には使わない
- 結果: `~/.cache/atemplate/results/doctor42-before-all/` と `doctor42-after-all/`。`--stats` で表を作り直せる。doctor の実行の数は、各回の `app` のセッションの記録（`~/.claude/projects/`）から Bash の `atemplate doctor` を数えた
- 実行の中断と再実行: 前の 9 回目でディスクが一杯になり（ENOSPC、同時に動くほかの測定の作業場所を含む）、残りの 4 回を別の実行で行った（`doctor42-before-b`、`-c`）。後の removed-member-race の 3 回は利用上限（`usage_limit_reached`）によりエージェントが動かずに 3 秒で終わったため、上限が戻った後に実行し直した（`doctor42-after-b`）。動かなかった 3 回は表に含めない。中断した回の採点の結果は使っていない
- 測定のコードの参照: 24 回とも無かった
