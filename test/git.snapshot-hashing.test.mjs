import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeGitBlobs } from "../src/git/blobs.mjs";
import { writeSnapshotTree } from "../src/git/snapshot.mjs";
import { git, withRepo, write } from "./helpers/repo.mjs";

test("snapshot hashing preserves order and exact bytes across argument batches", () =>
  withRepo((repo) =>
    withRepo((source) => {
      const names = Array.from(
        { length: 128 },
        (_, i) =>
          "long folder name/--" +
          String(i).padStart(5, "0") +
          "-\u96ea # ' file.ts",
      );
      if (process.platform !== "win32") names.push('newline\nand"quote.ts');
      const paths = names.map((name, i) => {
        write(source, name, Buffer.from(i === 0 ? "" : "data\0" + i));
        return join(source, name);
      });
      const before = git(source, "write-tree");
      assert.deepEqual(writeGitBlobs(repo, []), []);
      const ids = writeGitBlobs(repo, [...paths, paths[0]]);
      assert.equal(ids.length, paths.length + 1);
      assert.equal(ids.at(-1), ids[0]);
      for (const i of [0, 3, 64, paths.length - 1]) {
        assert.equal(
          ids[i],
          git(source, "hash-object", "--no-filters", "--", paths[i]),
        );
      }
      assert.equal(git(source, "write-tree"), before);
      assert.throws(() =>
        writeGitBlobs(repo, [paths[0], join(source, "missing.ts")]),
      );
    }),
  ));

test("only elected CRLF paths are projected and neither raw input changes", () =>
  withRepo((repo) =>
    withRepo((source) => {
      const bytes = Buffer.from("a\r\nb\rc\0d\r\n");
      const names = ["normalize.ts", "keep.ts"];
      for (const name of names) write(source, name, bytes);
      const first = writeSnapshotTree(repo, source, names, new Set([names[0]]));
      const second = writeSnapshotTree(repo, source, names);
      assert.notEqual(first, second);
      assert.equal(git(repo, "show", first + ":" + names[0]), "a\nb\rc\0d");
      assert.equal(git(repo, "show", first + ":" + names[1]), "a\r\nb\rc\0d");
      assert.equal(git(repo, "show", second + ":" + names[0]), "a\r\nb\rc\0d");
      for (const name of names)
        assert.deepEqual(readFileSync(join(source, name)), bytes);
    }),
  ));

test("snapshot paths can exceed the legacy Windows path limit", () =>
  withRepo((repo) =>
    withRepo((source) => {
      const name = "nested folder/".repeat(20) + "test.ts";
      const path = join(source, name);
      write(source, name, "long path\r\n");
      const [id] = writeGitBlobs(repo, [path]);
      assert.equal(git(repo, "cat-file", "blob", id), "long path");
    }),
  ));
