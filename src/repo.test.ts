// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { RevenueCat } from "./client/index.js";

const files = execFileSync("git", ["ls-files", "-co", "--exclude-standard"], {
  encoding: "utf8",
})
  .split("\n")
  .filter((path) => /\.(tsx?|mjs|md|yml|html|css)$/.test(path))
  .filter((path) => path !== "src/repo.test.ts" && !/_generated/.test(path))
  .filter((path) => existsSync(path))
  .map((path) => ({ path, text: readFileSync(path, "utf8") }));

const code = files.filter(({ path }) => /^(src|example)\//.test(path));
const source = code.filter(({ path }) => /^src\/(?!.*\.test)/.test(path));
const having = (from: typeof files, pattern: RegExp) =>
  from.filter(({ text }) => pattern.test(text)).map(({ path }) => path);
const read = (path: string) => readFileSync(path, "utf8");

test("no emojis", () => {
  expect(having(files, /\p{Emoji_Presentation}/u)).toEqual([]);
});

test("every TODO links to an issue", () => {
  expect(having(code, /\b(TODO|FIXME)\b(?!.*(#\d|https:))/)).toEqual([]);
});

test("no runtime dependencies", () => {
  expect(JSON.parse(read("package.json"))).not.toHaveProperty("dependencies");
});

test("only sync.ts saves a customer", () => {
  const save = /\.(insert|patch|replace)\(\s*["'`]subscribers|patch\((?!\s*")/;
  expect(having(source, save)).toEqual([
    "src/component/sync.ts",
    "src/test.ts",
  ]);
});

test("the README describes every method as its doc comment does", () => {
  const client = read("src/client/index.ts");
  const docs = [...client.matchAll(/\/\*\* (.+) \*\/\n {2}(\w+)\(/g)];
  const methods = Object.getOwnPropertyNames(RevenueCat.prototype);
  expect(["constructor", ...docs.map(([, , name]) => name)]).toEqual(methods);
  const readme = read("README.md").replaceAll("`", "");
  for (const [, text, name] of docs)
    expect(readme.match(new RegExp(`^\\| ${name}\\(.*`, "m"))?.[0]).toContain(
      text,
    );
});

test("the README names every setting", () => {
  const config = read("src/component/convex.config.ts");
  const settings = [...config.matchAll(/^ {4}([A-Z_]+):/gm)].map(
    ([, name]) => name!,
  );
  expect(settings.length).toBeGreaterThan(5);
  const readme = read("README.md");
  expect(settings.filter((name) => !readme.includes(name))).toEqual([]);
});

test("every export is imported somewhere else", () => {
  const inner = source.filter(({ path }) => path.startsWith("src/component/"));
  const unused = inner.flatMap(({ path, text }) =>
    [
      ...text.matchAll(
        /^export (?:async )?(?:const|function|class|type) (\w+)(?! = (?:internal)?(?:query|mutation|action|Query|Mutation|Action)\()\b/gm,
      ),
    ]
      .map(([, name]) => name!)
      .filter((name) => {
        const used = new RegExp(`\\{[^}]*\\b${name}\\b[^}]*\\} from`);
        return !files.some(
          (file) => file.path !== path && used.test(file.text),
        );
      })
      .map((name) => `${path}: ${name}`),
  );
  expect(unused).toEqual([]);
});
