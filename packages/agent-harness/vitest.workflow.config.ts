// Separate vitest project for `@workflow/vitest` smoke tests. Phase 04 ships
// the config so the `test:workflow` package script is wired and the
// `@workflow/vitest` devDep has a real consumer. Phase 04 does not author any
// `*.workflow.test.ts` files; later phases (08 product wiring) add the smoke
// test against a running Workflow World. With no matching files, vitest runs
// zero tests and exits 0 - that is the intentional Phase 04 state.

import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.workflow.test.ts"],
    environment: "node",
    passWithNoTests: true,
  },
});
