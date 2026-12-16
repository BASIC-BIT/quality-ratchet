import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { commit, git, withRepo, write } from "./helpers/repo.mjs";
import { withSourceSnapshot, writeSnapshotTree } from "../src/git/snapshot.mjs";
import { treeComparison } from "../src/git/comparison.mjs";
import { resolvePolicy } from "../src/config/resolve.mjs";

test("strict snapshots batch committed reads and preserve both trees' bytes", (t) =>
  withRepo(async (repo) => {
    const paths = Array.from({ length: 16 }, (_, i) => `src/${i} case.ts`);
    const bytes = (i) => Buffer.from([0, i, 13, 10, 255]);
    paths.forEach((path, i) => write(repo, path, bytes(i)));
    const baselineSha = commit(repo);
    write(repo, paths[0], Buffer.alloc(0));
    write(repo, "build/excluded.ts", "excluded");
    const headSha = commit(repo);
    write(repo, paths[1], "uncommitted");
    const comparison = treeComparison({
      repo,
      baselineSha,
      headSha,
      baseRef: "HEAD~1",
      treeSha: git(repo, "rev-parse", "HEAD^{tree}"),
    });
    const command = t.mock.method(childProcess, "execFileSync");
    syncBuiltinESMExports();
    try {
      await withSourceSnapshot(
        { comparison, policy: resolvePolicy() },
        (snapshot) => {
          for (const [i, path] of paths.entries()) {
            assert.deepEqual(readFileSync(join(snapshot.base, path)), bytes(i));
            assert.deepEqual(
              readFileSync(join(snapshot.current, path)),
              i ? bytes(i) : Buffer.alloc(0),
            );
          }
          assert.equal(
            existsSync(join(snapshot.current, "build/excluded.ts")),
            false,
          );
        },
      );
      const reads = command.mock.calls.filter(
        ({ arguments: [program, args] }) =>
          program === "git" && args.includes("cat-file"),
      );
      assert.ok(
        reads.length < paths.length,
        `${reads.length} Git blob reads for two small trees`,
      );
    } finally {
      command.mock.restore();
      syncBuiltinESMExports();
    }
  }));

function measuredTree(t, repo, source, paths, normalize) {
  const exec = childProcess.execFileSync;
  let previous = [],
    retained = false;
  const command = t.mock.method(
    childProcess,
    "execFileSync",
    (program, args, options) => {
      if (program === "git" && args.includes("hash-object")) {
        retained ||= previous.some((file) => existsSync(file));
        previous = args.filter((file) => file.startsWith(join(repo, "eol-")));
      }
      return exec(program, args, options);
    },
  );
  syncBuiltinESMExports();
  try {
    const tree = writeSnapshotTree(repo, source, paths, normalize);
    const hashes = command.mock.calls.filter(
      ({ arguments: [program, args] }) =>
        program === "git" && args.includes("hash-object"),
    );
    assert.ok(
      hashes.length < paths.length / 2,
      `${hashes.length} Git hash processes`,
    );
    assert.equal(retained, false, "a later batch retained normalized copies");
    return tree;
  } finally {
    command.mock.restore();
    syncBuiltinESMExports();
  }
}

test("snapshot writes batch Git work and preserve path, byte and EOL identities", (t) =>
  withRepo(async (repo) => {
    const source = join(repo, "input files");
    const paths = Array.from(
      { length: 128 },
      (_, i) => `src/${i} – ${"name".repeat(12)}.ts`,
    );
    paths.push("-leading-dash.ts", "space ☃.ts", "empty.ts", "raw.bin");
    if (process.platform !== "win32") paths.push('tab\tquote"\nnewline.ts');
    const normalize = new Set(paths.filter((_, i) => i % 2 === 0));
    paths.push("nested-directory/".repeat(16) + "long-name.ts");
    const algorithm = git(repo, "rev-parse", "--show-object-format");
    const expected = new Map();
    const originals = new Map();
    for (const path of paths) {
      const raw =
        path === "empty.ts"
          ? Buffer.alloc(0)
          : Buffer.concat([
              Buffer.from(`${path}\r\ntext\r\n`),
              Buffer.from([0, 255, 13]),
            ]);
      originals.set(path, raw);
      write(source, path, raw);
      const bytes = normalize.has(path)
        ? Buffer.from(raw.toString("latin1").replaceAll("\r\n", "\n"), "latin1")
        : raw;
      const hash = createHash(algorithm)
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      expected.set(path, `100644 blob ${hash}`);
    }
    const tree = measuredTree(t, repo, source, paths, normalize);
    const records = git(repo, "ls-tree", "-rz", tree)
      .split("\0")
      .filter(Boolean);
    assert.equal(records.length, paths.length);
    for (const record of records) {
      const tab = record.indexOf("\t");
      const path = record.slice(tab + 1);
      assert.equal(record.slice(0, tab), expected.get(path));
      assert.deepEqual(readFileSync(join(source, path)), originals.get(path));
    }
    const empty = writeSnapshotTree(repo, source, []);
    assert.equal(git(repo, "ls-tree", empty), "");
  }));

test("a failed batch removes temporary normalized files and rejects invalid source paths", () =>
  withRepo(async (repo) => {
    const source = join(repo, "capture");
    write(source, "one.ts", "text\r\n");
    const before = readdirSync(repo);
    assert.throws(
      () =>
        writeSnapshotTree(
          repo,
          source,
          ["one.ts", "missing.ts"],
          new Set(["one.ts"]),
        ),
      /missing\.ts/u,
    );
    assert.deepEqual(readdirSync(repo), before);
    assert.throws(
      () => writeSnapshotTree(repo, source, ["../src/base.ts"]),
      /Invalid Git source path/,
    );
  }));
