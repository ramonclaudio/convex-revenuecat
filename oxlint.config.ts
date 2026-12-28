import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: ["eslint", "typescript", "unicorn", "oxc", "import", "promise"],
  categories: { correctness: "error" },
  options: { typeAware: true },
  rules: {
    "no-console": ["error", { allow: ["warn", "error"] }],
    "typescript/ban-ts-comment": "error",
  },
  ignorePatterns: ["**/_generated"],
});
