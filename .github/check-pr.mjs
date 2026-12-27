// Checks the commits and the changelog of a branch: npm run check:pr
import { execFileSync } from "node:child_process";

const [base = "origin/main", head = "HEAD"] = process.argv.slice(2);
const git = (...args) =>
  execFileSync("git", args, { encoding: "utf8" }).trim().split("\n");
const types = "feat|fix|docs|refactor|perf|chore|test|ci|build";
const problems = [];

const commits = git(
  "log",
  "--no-merges",
  "--format=%h%x09%s",
  `${base}..${head}`,
);
for (const [hash, title] of commits
  .filter(Boolean)
  .map((line) => line.split("\t"))) {
  const wrong = (why) => problems.push(`${hash} "${title}": ${why}`);
  if (!new RegExp(`^(${types})(\\([a-z-]+\\))?!?: [a-z0-9\`]`).test(title))
    wrong("should look like `fix(sync): keep access while a retry waits`");
  if (title.length > 72)
    wrong(`is ${title.length} characters, 72 is the limit`);
  if (title.endsWith(".")) wrong("ends with a period");
  const body = git("log", "-1", "--format=%b", hash).join("\n");
  if (/co-authored-by:|generated with/i.test(body))
    wrong("credits a co-author");
}

const changed = git("diff", "--name-only", `${base}...${head}`);
if (
  changed.some((path) => /^src\/(?!.*(\.test\.|_generated))/.test(path)) &&
  !changed.includes("CHANGELOG.md")
)
  problems.push(
    "src/ changed, so add a line under [Unreleased] in CHANGELOG.md",
  );

for (const problem of problems) console.error(problem);
process.exitCode = problems.length ? 1 : 0;
