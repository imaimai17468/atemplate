---
name: atemplate-verify
description: reactive-state と Upwind のアプリを人が使う手順で操作し、2 人 × 2 タブ、権限マトリクス、バンドル、上限、配布物、コンパイラの拒否を検証して証拠を残す。/atemplate-verify と呼ばれたとき、または完了と言う前に使う。
disable-model-invocation: true
---

# atemplate verify

pstack の create-verification-skill の形に合わせた検証です。アプリごとの期待はアプリの `.atemplate/verify.json` に書きます。各検証の手順は [features/README.md](features/README.md) にあります。

CLI はアプリの `pnpm atemplate` です。以下では `atemplate` と書きます。Chromium が無ければインストール方法を出力して停止します。

## Launch

```sh
atemplate launch --app <アプリ> --port 3100 --fresh
```

- `reactive dev` を `--hostname 127.0.0.1 --port <port>` で起動します。authority は `<port>+1000` です。
- 使える状態は「ログに `authority http://` が出て GET / が 200」です。最初のコンパイルは数十秒かかります。
- `--fresh` は `.data/authority` を消して seed から再開します。
- 状態は `<アプリ>/.atemplate/run/launch.json` にあります。同じアプリで 2 つは起動しません。並列に実行するときはアプリを別のディレクトリにコピーします。

すべてをまとめて実行するときは次の 1 行です。起動済みのインスタンスが無ければ起動し、最後に停止します。

```sh
atemplate verify
```

push の前は `atemplate ready` を実行します。`pnpm check`、ビルド、`atemplate verify`、`atemplate verify formal` を順に実行し、すべて通った作業ツリーを `.atemplate/passed/` に記録します。pre-push フック（`atemplate/hooks/pre-push`）は、push するコミットの内容にこの記録が無ければ停止します。

試用するアプリが無いときは create-atemplate でテンプレートから作成します。reactive-state の fixture でも試せます。

```sh
node <atemplate のリポジトリ>/packages/create-atemplate/index.mjs <空のディレクトリ>
atemplate fixture <空のディレクトリ>
```

## Doctor

```sh
atemplate doctor --app <アプリ>          # バージョンと構成
atemplate verify doctor --app <アプリ>   # 起動したインスタンスが応答するか
```

異常があるときは最初にこの 2 つを実行します。

## Drive

```sh
atemplate verify <検証> --app <アプリ> [--only <シナリオ id>] [--url <base>] [--out <dir>]
```

| 検証 | 確認内容 | 手順 |
| -- | -- | -- |
| `two-users` | 2 人 × 2 タブで許された人にだけ更新が届く。`revoke` を書けば、開いたタブのまま権限を取り消した後に値が届かず書き込みも通らない | [two-users](features/two-users.md) |
| `matrix` | 権限の期待表を全員について画面と再送で検証する | [matrix](features/matrix.md) |
| `bundle` | ブラウザに配布する JS にサーバーのモジュールと秘密が無い | [bundle](features/bundle.md) |
| `limits` | 上限ちょうどは通り 1 つ超えは決められたエラーコードで断られる | [limits](features/limits.md) |
| `refusals` | コンパイラの拒否と古い生成物と回避策が無い | [refusals](features/refusals.md) |
| `ppr` | ルートごとの静的か動的かが期待どおりで、静的シェルにカナリアが無い | [ppr](features/ppr.md) |
| `arkor` | `.arkor/` の blob がそろい、配布物に秘密とソースマップが無い | [arkor](features/arkor.md) |
| `formal` | 権限チェックから生成したモデルを TLC で検査する。起動したインスタンスは不要。`<検証>` を省略した全検証には含まない | [atemplate-formal](../atemplate-formal/SKILL.md) |

`--url` を渡すと launch していないインスタンス（プレビューや本番）を相手にします。

## Evidence

- 証拠は `--out` に残ります。既定は `<アプリ>/.atemplate/evidence/<時刻>/<検証>/<シナリオ>/` です。
- 各シナリオに `result.json` と前後のスクリーンショットと ARIA スナップショットが残ります。
- 人が使う手順で操作します。サインインはボタンを押します。値は画面の入力欄に入力します。内部の setter やテスト用のエンドポイントは使いません。
- 書いたものは最後に元の値へ戻します。戻せなかったときは `restored: false` を報告します。
- 検証が通ったと言うときは結果の行と証拠の場所を返事に貼ります。

## Cleanup

```sh
atemplate cleanup --app <アプリ>
```

launch が起動したプロセスのグループだけを停止します。プロセス名では停止しません。証拠は消しません。

## 検証を追加するとき

- まず `.atemplate/verify.json` に期待を書きます。形は各 feature のファイルにあります。
- 追加した期待は、不具合を入れた状態で失敗することを一度示します。fixture なら権限の 1 行を消すと失敗します。
- 通らない検証を弱めません。失敗した理由は feature のファイルの Gotchas に書きます。
