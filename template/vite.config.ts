// atemplate:managed atemplate upgrade が更新する。直すと atemplate doctor が知らせる。
// Vite+ は lint・整形・テスト・タスクにだけ使う。アプリの dev と build は reactive-state と Upwind（Turbopack）。
import ultracite from "ultracite/oxfmt";
import { defineConfig } from "vite-plus";

import lint from "./oxlint.config.ts";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    include: ["src/**/*.test.ts", "src/**/*.test.tsx"],
    // oracles が別の vitest を読み込まないようにする。
    server: { deps: { inline: ["@tanstack/oracles"] } },
  },
  lint: { ...lint, options: { typeAware: true, typeCheck: true } },
  fmt: {
    ...ultracite,
    ignorePatterns: [
      ...(ultracite.ignorePatterns ?? []),
      ".next/**",
      ".reactive/**",
      "src/app/api/reactive-state/**",
      // 管理ファイルと atemplate rules の出力。整形すると atemplate doctor が改変と報告し、upgrade で衝突する。
      "atemplate/**",
      ".agents/**",
      ".claude/**",
      ".cursor/**",
      ".github/workflows/atemplate.yml",
      "AGENTS.md",
      "CLAUDE.md",
    ],
  },
  run: {
    tasks: {
      typecheck: {
        command: "node atemplate/vendor/atemplate/cli/src/cli.ts typecheck",
      },
      build: {
        command: "upwind build",
        cache: {
          input: [{ auto: true }, "!.next/**", "!.arkor/**"],
          output: [".next/**", ".arkor/**", "!.next/cache/**"],
        },
      },
    },
  },
});
