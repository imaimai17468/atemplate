// atemplate:managed atemplate upgrade が更新する。直すと atemplate doctor が知らせる。
import { realpathSync } from "node:fs";
import { createRequire } from "node:module";

import { withReactiveState } from "@arkorlab/reactive-state/next/config";
import type { NextConfig } from "next";

const require = createRequire(import.meta.url);

const reactiveAdapter =
  require.resolve("@arkorlab/reactive-state/next/adapter");

// ビルドは reactive-state のアダプタを通る。その後ろでホストのアダプタが .arkor/ を書く。
// Arkor のようにホストが NEXT_ADAPTER_PATH で自分のアダプタを渡すときはそれを、無ければ Upwind のアダプタを使う。
// adapterPath は NEXT_ADAPTER_PATH より優先されるので、ここでつながないとホストのアダプタは使われない。
// reactive-state のアダプタを node_modules の側のパスで渡されることもあるので、実体のパスで比べる。
const hostAdapter = process.env["NEXT_ADAPTER_PATH"];
const isReactiveAdapter = (file: string) => {
  try {
    return realpathSync(file) === realpathSync(reactiveAdapter);
  } catch {
    return false;
  }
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
