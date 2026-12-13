# atemplate

Arkor の [reactive-state](https://github.com/arkorlab/reactive-state) と [Upwind](https://github.com/arkorlab/upwind) で開発するアプリケーションを、エージェントに作業させるためのスタックです。
reactive-state のアプリでは、テストに合格しても、別のタブに更新が届かない、閲覧のみのユーザーが書き込めるといった不具合が残ることがあります。atemplate はエージェントにアプリケーションを起動させ、複数のユーザーとタブで動作を確認させます。確認に合格した内容でなければ push できません。

エージェントの作業手順は [pstack](https://github.com/backnotprop/pstack) のスキルに委ねます。Arkor 公式のプロジェクトではありません。

## 始め方

必要要件: Node.js 24.15 以上、pnpm 10、画面の検証用の Chromium（作成したアプリケーションで `node node_modules/playwright-core/cli.js install chromium`）、形式検証用の Java 11 以上（無ければ mise で temurin 21 を導入）

1. アプリケーションを作成します。npm には未公開のため、リポジトリから実行します。

   ```sh
   git clone https://github.com/imaimai17468/atemplate.git
   node atemplate/packages/create-atemplate/index.mjs my-app
   ```

2. atemplate のスキルをインストールします。pstack はアプリケーションに含まれます。

   | ハーネス | インストール方法 |
   | -- | -- |
   | Claude Code | `/plugin marketplace add imaimai17468/atemplate` → `/plugin install atemplate@atemplate` |
   | Cursor | `git clone https://github.com/imaimai17468/atemplate.git ~/.cursor/plugins/local/atemplate` → コマンドパレットの **Developer: Reload Window**（シンボリックリンクは読み込まれません） |
   | Codex ほか | `npx skills add imaimai17468/atemplate -g`（`~/.agents/skills/` に入れ、アプリにはファイルを残しません） |

3. アプリケーションのディレクトリで、エージェントに `/atemplate-mode` を付けて作業を依頼します（Claude Code では `/atemplate:atemplate-mode`、Codex では `$atemplate-mode`）。

## 作業の流れ

1. エージェントが、変更するファイルに対応するルール（`atemplate/rules/`）を読んで実装
2. `pnpm atemplate ready` で型検査、lint、テスト、ビルド、画面の検証、形式検証を実行し、合格した内容を記録。全段が通った内容からの変更が文言・テスト・Markdown だけなら、画面の検証の一部と形式検証を省き、省いた段を記録に残す
3. pre-push フックが、記録の無い内容の push を拒否
4. CI が同じ検証を再実行

## 検証

| 検証 | 内容 |
| -- | -- |
| `atemplate verify two-users` | アプリケーションを起動し、2 ユーザー × 2 タブで、許可されたユーザーにだけ更新が再読み込みなしで届くかを確認 |
| `atemplate verify matrix` | 権限の全組み合わせを、画面操作とリクエストの再送で確認 |
| `atemplate verify refusals` | コンパイラの拒否、古い生成物、拒否を避ける回避策の有無 |
| `atemplate verify bundle` | ブラウザに配る JS に、サーバーのモジュールと秘密が含まれていないか |
| `atemplate verify formal` | 権限判定から生成したモデルを TLA+ で全状態検査 |
| lint | フレームワークの落とし穴を記述時に検出（`one-root-per-page`、`operation-transaction` など 6 つ） |

効果の測定の結果は [evals/README.md](evals/README.md) にあります。

## 制約

- 依存のバージョンは固定（Next.js 16.4.5、React 19.3.1、Upwind 0.4.0。reactive-state と pstack は `atemplate/stack.json` に記載のコミット）
- reactive-state と Upwind はどちらも 1.0 より前のバージョン
- `pnpm atemplate upgrade` で更新するのは、`atemplate/managed.json` に記載の管理ファイルのみ。アプリケーションで変更した箇所は 3-way マージで保持

## 開発

```sh
pnpm install
pnpm typecheck && pnpm test
pnpm check                         # スキルの形式、Codex 用 openai.yaml、雛形の CI の確認
node evals/src/run.ts --calibrate  # 効果測定の採点の較正
```

構成と記述ルールは [AGENTS.md](AGENTS.md)、設計は [docs/design.md](docs/design.md)、出典は [THIRD_PARTY.md](THIRD_PARTY.md) にあります。

## ライセンス

MIT
