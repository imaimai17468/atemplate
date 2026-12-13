---
name: principle-check-version-before-reading
description: reactive-state や Upwind や Next.js のドキュメントを読む前、記憶でコードを書きそうになったときに使う。インストールされているバージョンを確認し、そのバージョンのドキュメントを読む。
disable-model-invocation: true
---

# バージョンを確認してから読む

reactive-state も Upwind も 1.0 前で、main はインストールされているバージョンより先に進んでいます。Next.js もエージェントが学習したバージョンより新しいことがあります。別のバージョンのページや記憶で書くと、存在しない API を使います。

- ドキュメントのベース URL は、AGENTS.md の atemplate の節にある URL と同じコミットのものを使います。バージョンを上げた後は `pnpm atemplate doctor` で確かめます。
- reactive-state は atemplate が固定したコミットのページを読みます。
- Upwind は `atemplate doctor` が出力するタグのページを読みます。0.5.0 のタグの文書はリリースの前に書かれたため、Next release の印が付いたものも 0.5.0 に入っています。
- Next.js は `node_modules/next/dist/docs/` を読みます（Next.js が AGENTS.md に書く規則）。
- バージョンを上げたら **Upgrade** のプレイブックで読み直します。
