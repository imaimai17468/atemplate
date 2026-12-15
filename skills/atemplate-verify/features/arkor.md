# 配布物（.arkor/）

Upwind が出力する配布物 `.arkor/` を検査します。`bundle.json` が指す blob がそろってハッシュが一致するか、配布するファイルすべてに秘密やカナリアが無いか、ソースマップを配布していないかを見ます。

## Sub-features

- `integrity`: prerender と静的ファイルの blob が全部あり、内容の sha256 が bundle.json と同じ。
- `no-source-map`: `.map` を配布していない。
- `scan`: 静的シェルと静的ファイル（JS、CSS、JSON、HTML、SVG）にカナリアと秘密と環境変数の値が無い。

## How to get to it (user POV)

- ホストは `.arkor/` をそのまま受け取って配布します。ここにあるものはすべて、誰でも取得できるとみなします。

## Driving it with atemplate

Preconditions: アプリの依存関係がインストールされている。Upwind のアダプタでビルドできる。

- 実行: `atemplate verify arkor --app <アプリ>` → `ok arkor` で終了コード 0。
- ビルド済みのものを検査: `atemplate verify arkor --app <アプリ> --dir <アプリ>/.arkor`。CI で作成した `.arkor/` を配布前に検査するときに使います。

## ローカル・本番の形・本番で同じ結果か

- 画面の検証（`two-users` `matrix` `limits`）は `--url <base>` で launch していないインスタンスを対象にできます。本番の形で起動したインスタンスや本番の URL を渡し、ローカルと同じ結果になるかを比べます。
- 本番は Arkor で、authority は Durable Object として動きます。配る前の本番の形での確認は、`next start` と reactive-state の Node の authority で行います。`upwind preview` と `upwind deploy` はこのスタックでは使えません。理由と手順は ship のプレイブックにあります。
- 本番へのデプロイとロールバックは取り消しにくい操作です。オペレーターが手で行い、その後に `--url` で同じ検証を実行します。ロールバックの後にも実行し、前のバージョンの結果に戻ることを確認します。

## Gotchas

- `atemplate verify bundle` はソースマップ付きのビルドを別に作成します。`arkor` が検査するのはソースマップを付けない配布用のビルドです。
