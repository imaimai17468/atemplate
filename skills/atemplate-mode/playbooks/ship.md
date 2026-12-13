### Ship（build・本番の形での起動・deploy の各段で同じ検証を通す）

**デプロイとロールバックは取り消しにくいので、オペレーターが行います。** エージェントは各段の検証を用意して実行します。

このスタックの本番の形は、`upwind build` の成果物を `next start` で配り、reactive-state の Node の authority を同じマシンで動かす形です。`upwind preview` と `upwind deploy` は使えません。インストールしている Upwind 0.4.0 にはこの 2 つのコマンドが無く、0.5.0 でも自前の Durable Object を持つビルドを拒否します（`U:storage/durable-objects.md` の Where they run）。reactive-state の authority の Durable Object は Upwind に登録されず、`.arkor/` に入りません。そのまま Cloudflare に配ると、すべての呼び出しが `AUTHORITY_NOT_CONFIGURED`（503）になります（`R:guides/deployment.md` の Running the authority）。

1. `R:guides/deployment.md` を読みます。デモのサインインを自分のセッションに替えたかを確認します。
2. ローカル: `pnpm check` と `pnpm build` と `pnpm atemplate verify` を通します。`ppr` と `arkor` で、意図せず動的になったルートや配布物の秘密が無いことを見ます。
3. CI で作成した `.arkor/` を配布するなら、それに対して `atemplate verify arkor --dir <.arkor>` と `atemplate verify ppr --dir <.arkor>` を実行します。
4. 本番の形での起動: `pnpm build` の後、`R:guides/deployment.md` の The Node authority の手順で、authority を起動してから `REACTIVE_ENGINE_URL` と `REACTIVE_ENGINE_TOKEN` を付けて `pnpm exec next start` を起動します。ポートは `atemplate launch` と重ならないものにします。`atemplate verify two-users --url <URL>` と `matrix` と `limits` を実行し、ローカルと同じ結果か比べます。
5. 本番: オペレーターがデプロイしたら、同じ検証を `--url <本番>` で実行します。書き込みを伴う検証は本番のデータに書くので、オペレーターに確認してから実行します。
6. ロールバック: オペレーターが前のバージョンに戻したら、もう一度実行して前のバージョンの結果に戻ることを見ます。
7. 各段の結果の行と証拠の場所を PR かリリースの記録に貼ります。

**Reply:** 段ごとの結果、違った所、オペレーターに頼んだ操作。
