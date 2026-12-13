---
name: atemplate-doctor
description: reactive-state と Upwind のアプリのバージョンと構成を確認し、インストールされているバージョンに合う公式ドキュメントの raw URL を出力する。/atemplate-doctor と呼ばれたとき、バージョンを上げた後、アプリの構成や vendor・管理ファイルのずれを疑うときに使う。
disable-model-invocation: true
---

# atemplate doctor

```sh
pnpm atemplate doctor
pnpm atemplate doctor --json
```

CLI は create-atemplate で作成したアプリに含まれています。ほかのアプリでは atemplate のリポジトリで `pnpm atemplate doctor --app <アプリ>` を実行します。

## 確認項目

| 項目 | 失敗にする条件 |
| -- | -- |
| Node.js | 24.15 より古い |
| Next.js | 16 でない。16.4.5 以外は警告 |
| React | 19.3 でない |
| reactive-state | インストールされているコミットが不明なら警告し main を読む |
| Upwind | パッケージのバージョンがそろっていない。0.5.0 より前のアダプタで Next.js 16.5 以上 |
| 構成 | App Router でない。pages がある。pageExtensions を変えている。cacheComponents が false。webpack で実行する |
| pstack | `.claude/skills` か `.agents/skills` の pstack が `atemplate/stack.json` のコミットでない。アプリの外にバージョンの違う pstack があれば警告。`stack.json` に pstack が無い古いアプリでは、見つからなければ失敗、0.15.51 以外は警告 |
| 管理ファイル | 無ければ失敗。変更されていれば警告（`atemplate/manifest.json` のハッシュと比べる） |
| vendor | `atemplate/vendor/reactive-state` が `atemplate/stack.json` のコミットでなければ失敗 |
| ルール | `atemplate/rules` から生成したファイルが古ければ警告 |

対応バージョンの表は atemplate のリポジトリの `packages/verify/src/support.ts` にあります。バージョンを上げるときはここを修正してテストを追加します。

## 結果の使い方

- FAIL が 1 つでもあれば終了コード 1 です。修正するまで先へ進みません。
- 「読むドキュメント」の URL をドキュメントのベース URL にします。
- reactive-state は npm に公開されるまでバージョンのタグがありません。アプリの `.atemplate/config.json` に `{"reactiveStateRef": "<コミット>"}` を書くとそのコミットのページを読みます。
- Upwind 0.5.0 はタグのドキュメントを読みます。このタグの文書はリリースの前に書かれたため、Next release の印が付いた節も 0.5.0 に入っています。0.4.0 以前はタグにドキュメントが無いので main を読み、Next release の印が付いた節は使いません。
