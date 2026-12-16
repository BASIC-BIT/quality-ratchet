import { globSync } from "node:fs";
import { spawnSync } from "node:child_process";

const files = globSync("test/**/*.test.mjs", {
  exclude: ["test/fixtures/**", "test/helpers/**"],
}).sort();
if (files.length === 0) throw new Error("No test files found");

// Let each memory-heavy suite (such as the 64 MiB Git read) exit before
// starting the next one or the parallel pool, even after a failed test.
const isolated = [];
const parallel = [];
for (const file of files) {
  if (file.endsWith(".serial.test.mjs")) isolated.push([file]);
  else parallel.push(file);
}
for (const group of [...isolated, parallel]) {
  if (!group.length) continue;
  const result = spawnSync(process.execPath, ["--test", ...group], {
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw result.error;
  if (result.status !== 0)
    process.exitCode = Math.max(process.exitCode ?? 0, result.status ?? 1);
}
