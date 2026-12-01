import { defineConfig } from "vitest/config";

// Live tests hit the hosted Supabase project; run with `npm run test:live`.
export default defineConfig({
  test: {
    environment: "node",
    include: ["supabase/live/**/*.test.ts"],
    fileParallelism: false,
  },
});
