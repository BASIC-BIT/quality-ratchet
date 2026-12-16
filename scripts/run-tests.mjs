import { globSync } from "node:fs";
import { basename } from "node:path";
import { spawnSync } from "node:child_process";

const files = globSync("test/**/*.test.mjs", {
  exclude: ["test/fixtures/**", "test/helpers/**"],
}).sort();
if (files.length === 0) throw new Error("No test files found");
// Keep the real 64 MiB Git read out of the parallel test pool. Let its
// process exit before starting the rest, even when that test fails.
const limits = files.filter((file) => basename(file) === "git.blobs.test.mjs");
const others = files.filter((file) => !limits.includes(file));
for (const group of [limits, others]) {
  if (!group.length) continue;
  const result = spawnSync(process.execPath, ["--test", ...group], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
