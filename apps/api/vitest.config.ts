import path from "path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    globals: true,
    testTimeout: 120000,
    hookTimeout: 120000,
    reporters: "default"
  },
  resolve: {
    alias: {
      "@thermobus/common": path.resolve(__dirname, "../../packages/common/src"),
      "@thermobus/db": path.resolve(__dirname, "../../packages/db/src")
    }
  }
});
