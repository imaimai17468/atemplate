# 工程ごとに読む公式ページ

`R:` は reactive-state のベース URL で、AGENTS.md の atemplate の節にある公式の規則の URL の `docs/` までです。`U:` は Upwind のベース URL で、0.5.0 では `https://raw.githubusercontent.com/arkorlab/upwind/v0.5.0/web-site/src/content/docs/` です。このタグの文書はリリースの前に書かれたため、Next release の印が付いたものも 0.5.0 に入っています。どちらも `atemplate doctor` が出力します。
ページの内容は転載していません。必ず URL を開いて読みます。

reactive-state の各ページには Copy prompt があります。作業がそのプロンプトに合うときはプロンプトの規則も守ります。

## どの作業でも

| 何を | ページ |
| -- | -- |
| 規則の要約と AGENTS.md 用の文 | `R:ai/agents.md` |
| 言葉の意味 | `R:reference/glossary.md` |
| インストールされている Upwind で使える機能 | `U:resources/release-status.md` |
| エージェントが dev サーバーを待つ方法 | `U:get-started/agents.md` |

## 工程ごと

| 工程 | ページ |
| -- | -- |
| 導入 | `R:getting-started/quickstart.md` `U:get-started/existing-app.md` |
| 既存の画面を移す | `R:guides/adopt-in-existing-app.md` `R:concepts/reactive-components.md` |
| 権限 | `R:concepts/authorization.md` `R:guides/route-middleware.md` |
| state と更新 | `R:concepts/state.md` `R:concepts/live-updates.md` `R:concepts/sharing-and-caching.md` |
| サーバー操作 | `R:concepts/server-operations.md` `R:guides/errors-and-status.md` |
| どこで何が動くか | `R:concepts/modules.md` `R:concepts/how-it-works.md` |
| テーブルとデータベース | `R:guides/database.md` `R:guides/drizzle.md` `U:storage/database.md` |
| サインイン | `R:guides/authentication.md` `U:storage/auth.md` |
| コンパイラの拒否 | `R:reference/compiler-rules.md` `R:guides/troubleshooting.md` |
| 上限とエラーコード | `R:reference/limits.md` `R:reference/error-codes.md` |
| 設定と CLI | `R:reference/configuration.md` `R:reference/cli.md` `U:reference/configuration.md` `U:reference/cli.md` |
| ビルドと配布物 | `R:guides/deployment.md` `U:concepts/build-output.md` `U:concepts/how-it-works.md` |
| 本番の形での起動、デプロイ、Durable Object | `R:guides/deployment.md` `U:storage/durable-objects.md` |
| 動作の不具合 | `U:resources/troubleshooting.md` `U:develop/observability.md` |
