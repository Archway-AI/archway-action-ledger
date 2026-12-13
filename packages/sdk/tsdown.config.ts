import { defineConfig } from "tsdown";

export default defineConfig({
  entry: ["src/index.ts", "src/ai-sdk.ts", "src/mcp.ts", "src/cli.ts"],
  format: ["esm"],
  dts: true,
  clean: true,
  sourcemap: true,
});
