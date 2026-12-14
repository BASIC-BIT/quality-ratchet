import test from "node:test";
import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { git, withRepo, write } from "./helpers/repo.mjs";
import { writeSnapshotTree } from "../src/git/snapshot.mjs";

function measuredTree(t, repo, source, paths, normalize) {
  const command = t.mock.method(childProcess, "execFileSync");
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
      /Git hash-object failed/,
    );
    assert.deepEqual(readdirSync(repo), before);
    assert.throws(
      () => writeSnapshotTree(repo, source, ["../src/base.ts"]),
      /Invalid Git source path/,
    );
  }));
