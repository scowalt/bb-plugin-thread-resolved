import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "better-sqlite3": fileURLToPath(new URL("./tests/better-sqlite3-on-bun.ts", import.meta.url)) },
  },
  test: { server: { deps: { inline: ["zod", "@get-bb/plugin-sdk"] } } },
});
