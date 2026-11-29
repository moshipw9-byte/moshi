import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// Test-only secrets. Fixed values so tests are deterministic; never used anywhere else.
const TEST_PEPPER = "dGVzdC1wZXBwZXItdGVzdC1wZXBwZXItdGVzdC1wZXA";
const TEST_WRAP_KEYS = {
  WRAP_KEY_20261001: "AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE",
  WRAP_KEY_20261101: "AgICAgICAgICAgICAgICAgICAgICAgICAgICAgICAgI",
};

export default defineConfig({
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.toml" },
      miniflare: { bindings: { LOCATOR_PEPPER: TEST_PEPPER, ...TEST_WRAP_KEYS } },
    }),
  ],
  test: { include: ["tests/api/**/*.test.ts"], testTimeout: 20000 },
});
