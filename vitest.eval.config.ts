import path from "node:path";
import { defineConfig } from "vitest/config";

/** Paid evaluations against the real Claude API. Run on purpose only: npm run ai:compare */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "src"),
      "server-only": path.resolve(import.meta.dirname, "tests/unit/server-only-stub.ts"),
    },
  },
  test: {
    include: ["tests/eval/**/*.eval.ts"],
    environment: "node",
    testTimeout: 1_800_000,
  },
});
