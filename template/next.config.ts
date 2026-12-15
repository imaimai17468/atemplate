// atemplate:managed atemplate upgrade が更新する。直すと atemplate doctor が知らせる。
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { withReactiveState } from "@arkorlab/reactive-state/next/config";
import type { NextConfig } from "next";

const require = createRequire(import.meta.url);

const reactiveAdapter =
  require.resolve("@arkorlab/reactive-state/next/adapter");

// ビルドは reactive-state のアダプタを通る。その後ろでホストのアダプタが .arkor/ を書く。
// Arkor のようにホストが NEXT_ADAPTER_PATH で自分のアダプタを渡すときはそれを、無ければ Upwind のアダプタを使う。
// adapterPath は NEXT_ADAPTER_PATH より優先されるので、ここでつながないとホストのアダプタは使われない。
// reactive-state のアダプタ自身を渡されることもある（atemplate verify の本番ビルドなど）。
// パスはコピーやリンクで変わるので、ファイルの属するパッケージの名前で見分ける。
const hostAdapter = process.env["NEXT_ADAPTER_PATH"];
const isReactiveAdapter = (file: string) => {
  for (
    let dir = path.dirname(file);
    dir !== path.dirname(dir);
    dir = path.dirname(dir)
  ) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      const data: unknown = JSON.parse(readFileSync(manifest, "utf-8"));
      return (
        typeof data === "object" &&
        data !== null &&
        "name" in data &&
        data.name === "@arkorlab/reactive-state"
      );
    }
  }
  return false;
};
process.env["REACTIVE_STATE_PLATFORM_ADAPTER"] ??=
  hostAdapter !== undefined &&
  hostAdapter !== "" &&
  !isReactiveAdapter(hostAdapter)
    ? hostAdapter
    : require.resolve("@stayingupwind/adapter");

const config: NextConfig = {
  adapterPath: reactiveAdapter,
  // reactive-state は文字どおり書いた true を要る。
  cacheComponents: true,
  partialPrefetching: true,
  reactCompiler: true,
};

export default withReactiveState(config, { database: "@/data/db#db" });
