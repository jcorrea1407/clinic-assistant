import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.test.ts"],
    // Tests never read the real CMS, even if the shell has a token: clients
    // answer from their bundled sheets, and Webflow tests use a fake.
    env: { WEBFLOW_TOKEN: "" },
  },
});
