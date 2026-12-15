### Ship（build・本番の形での起動・deploy の各段で同じ検証を通す）

**デプロイとロールバックは取り消しにくいので、オペレーターが行います。** エージェントは各段の検証を用意して実行します。

このスタックは Arkor に配ります。Arkor は GitHub のリポジトリからビルドし、reactive-state の authority を Durable Object として動かします。そのためには、最初のデプロイの前にプロジェクトの Bindings で Durable Object 名前空間を登録します（名前 `REACTIVE_AUTHORITY`、モジュール `.reactive/durable-object.mjs`、クラス `ReactiveAuthority`）。登録が無いと、すべての呼び出しが `AUTHORITY_NOT_CONFIGURED`（503）になります（`R:guides/deployment.md` の Running the authority）。Arkor のアダプタは `next.config.ts` が reactive-state のアダプタの後ろにつなぎます。Upwind 自身の `upwind preview` と `upwind deploy` は、Durable Object を持つビルドを拒否するので使えません（`U:storage/durable-objects.md` の Where they run）。

1. `R:guides/deployment.md` を読みます。デモのサインインを自分のセッションに替えたかを確認します。
2. ローカル: `pnpm check` と `pnpm build` と `pnpm atemplate verify` を通します。`ppr` と `arkor` で、意図せず動的になったルートや配布物の秘密が無いことを見ます。
3. 本番の形での起動: Arkor に配る前に、手元で authority と Next.js を分けて動かして確かめます。`pnpm build` の後、`R:guides/deployment.md` の The Node authority の手順で authority を起動し、`REACTIVE_ENGINE_URL` と `REACTIVE_ENGINE_TOKEN` を付けて `pnpm exec next start` を起動します。ポートは `atemplate launch` と重ならないものにします。`atemplate verify two-users --url <URL>` と `matrix` と `limits` を実行し、ローカルと同じ結果か比べます。
4. 本番: オペレーターが Arkor でデプロイしたら、同じ検証を `--url <本番>` で実行します。書き込みを伴う検証は本番のデータに書くので、オペレーターに確認してから実行します。ビルドやデプロイが失敗したら、Arkor のビルドログの最初のエラーをオペレーターから受け取り、手元で再現してから直します。
5. ロールバック: オペレーターが前のバージョンに戻したら、もう一度実行して前のバージョンの結果に戻ることを見ます。Durable Object のクラスは環境で共有され、ロールバックしても前のクラスには戻りません。
6. 各段の結果の行と証拠の場所を PR かリリースの記録に貼ります。

**Reply:** 段ごとの結果、違った所、オペレーターに頼んだ操作。
