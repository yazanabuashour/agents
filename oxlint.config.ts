import policy from "@yazanabuashour/oxlint-config"
import { defineConfig } from "oxlint"

export default defineConfig({
  extends: [policy],
  overrides: [
    {
      files: ["src/json.ts"],
      rules: {
        "project/no-runtime-typeof": ["error", { allowInTypeGuards: true }],
      },
    },
  ],
})
