# 出典

atemplate が参照するプロジェクトです。コードを複製した場合はここに記載します。

| プロジェクト | ライセンス | 利用方法 |
| -- | -- | -- |
| [pstack](https://github.com/backnotprop/pstack)（[cursor/plugins/pstack](https://github.com/cursor/plugins/tree/main/pstack) のミラー） | MIT, Copyright (c) 2026 Lauren Tan | このリポジトリには含めません。生成したアプリケーションには含まれます。`atemplate/bin/sync.mjs` が `atemplate/stack.json` に記載のコミットを `atemplate/vendor/pstack` に取得します（LICENSE も配置します）。スキルは `.claude/skills/` と `.agents/skills/` にも配置します。いずれもアプリケーションの Git の管理対象外です。atemplate のスキルは pstack のスキルを名前で参照します。形式（create-verification-skill の構成、worker.md、principle-*、Codex 用の openai.yaml）は pstack に準拠しています。 |
| [reactive-state](https://github.com/arkorlab/reactive-state) | MIT OR Apache-2.0 | このリポジトリには含めません。生成したアプリケーションには含まれます。`atemplate/bin/sync.mjs` が `atemplate/stack.json` に記載のコミットの `packages/reactive-state` を `atemplate/vendor/` に取得します（LICENSE と NOTICE も配置します）。ドキュメントは raw URL で参照させます。検証と効果測定では、固定したコミットの fixture アプリケーションを取得して使用します。 |
| [Upwind](https://github.com/arkorlab/upwind) | MIT OR Apache-2.0 | このリポジトリには含めません。生成したアプリケーションには npm の依存パッケージとして含まれます（`upwind` と `@stayingupwind/adapter` の 0.5.0）。ドキュメントは raw URL で参照させます。`template/` は `create-upwind` 0.4.0 の出力（`gitignore` `postcss.config.mjs` `src/app/globals.css` と `next.config.ts` の adapterPath の記述）をもとにしています。 |
