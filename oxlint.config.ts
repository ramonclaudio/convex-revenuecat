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
  ignorePatterns: ["dist", "example/dist", "**/_generated"],
});
