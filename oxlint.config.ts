import { defineConfig } from "oxlint";

export default defineConfig({
  plugins: [
    "eslint",
    "typescript",
    "unicorn",
    "oxc",
    "import",
    "promise",
    "react",
  ],
  categories: { correctness: "error" },
  options: { typeAware: true },
  rules: {
    "no-console": ["error", { allow: ["error"] }],
    "typescript/ban-ts-comment": "error",
  },
  ignorePatterns: ["dist", "example/dist", "**/_generated"],
});
