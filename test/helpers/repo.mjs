import { execFile, execFileSync } from "node:child_process";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveComparison } from "../../src/git/comparison.mjs";
import { resolvePolicy } from "../../src/config/resolve.mjs";
export const toolRoot = dirname(
  dirname(dirname(fileURLToPath(import.meta.url))),
);
export const scanContext = (repo, input = {}, base = "HEAD") => ({
  comparison: resolveComparison({ repo, base }),
  policy: resolvePolicy({ schemaVersion: 1, ...input }),
  toolRoot,
});
const run = promisify(execFile);
function gitOptions(repo) {
  return {
    windowsHide: true,
    cwd: repo,
    encoding: "utf8",
    shell: false,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
    },
  };
}
export function git(repo, ...args) {
  return execFileSync("git", args, gitOptions(repo)).trim();
}
export function write(repo, path, text) {
  mkdirSync(dirname(join(repo, path)), { recursive: true });
  writeFileSync(join(repo, path), text);
}
export function commit(repo, message = "fixture") {
  git(repo, "add", "--all");
  return commitIndex(repo, message);
}
// Reuse one block even at the real 64 MiB boundary.
export function* repeatedBytes(size, byte) {
  const block = Buffer.alloc(64 * 1024, byte);
  for (let remaining = size; remaining > 0; remaining -= block.length) {
    yield block.subarray(0, remaining);
  }
}
// Stream directly into the temporary object store without a working copy.
// Keep using commitBlobs for later commits that must retain these fixtures.
// commit() runs git add --all and stages absent working files as deletions.
export async function commitBlobs(repo, files) {
  for (const [path, content] of Object.entries(files)) {
    const input =
      typeof content === "string" || Buffer.isBuffer(content)
        ? [content]
        : content;
    const hash = run("git", ["hash-object", "-w", "--stdin"], gitOptions(repo));
    const [{ stdout }] = await Promise.all([
      hash,
      pipeline(input, hash.child.stdin),
    ]);
    git(
      repo,
      "update-index",
      "--add",
      "--cacheinfo",
      "100644",
      stdout.trim(),
      path,
    );
  }
  return commitIndex(repo, "fixture blobs");
}
function commitIndex(repo, message) {
  git(
    repo,
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--no-verify",
    "-qm",
    message,
  );
  return git(repo, "rev-parse", "HEAD");
}
export async function withRepo(callback) {
  const repo = mkdtempSync(join(tmpdir(), "quality-git-test-"));
  try {
    git(repo, "init", "-q", "--initial-branch=main");
    write(repo, "src/base.ts", "export const base = 1;\n");
    commit(repo);
    return await callback(repo);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
}
