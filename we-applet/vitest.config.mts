import {defineConfig} from "vitest/config";

/** The unit tests are pure: no vite plugins, no app aliases */
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
});
