import test from "node:test";
import assert from "node:assert/strict";
import {
  parseBlobBatch,
  parseBlobMetadata,
  readGitBlobs,
} from "../src/git/blobs.mjs";
import { gitOutputLimit, SetupError } from "../src/git/commands.mjs";
import { git, write, commit, withRepo } from "./helpers/repo.mjs";

const hash = (repo, file) => git(repo, "rev-parse", `HEAD:${file}`);

test("batched committed blobs preserve order, empty, repeated and binary bytes", () =>
  withRepo((repo) => {
    const binary = Buffer.from("hello\r\n\u96ea\0done\n", "utf8");
    write(repo, "empty.txt", "");
    write(repo, "unicode space.txt", binary);
    commit(repo);
    const empty = hash(repo, "empty.txt"),
      data = hash(repo, "unicode space.txt");
    assert.deepEqual(
      [...readGitBlobs(repo, [data, empty, data])],
      [binary, Buffer.alloc(0), binary],
    );
    assert.deepEqual([...readGitBlobs(repo, [])], []);
    assert.throws(() => [...readGitBlobs(repo, ["--unsafe"])]);
    assert.throws(() => [...readGitBlobs(repo, ["0".repeat(40)])]);
    assert.throws(() => [
      ...readGitBlobs(repo, [git(repo, "rev-parse", "HEAD")]),
    ]);
  }));

test("metadata for a partial or reordered response cannot be paired with paths", () => {
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  assert.throws(() => parseBlobMetadata([first, second], `${first} blob 1\n`), {
    name: "SetupError",
    message: "Incomplete Git blob metadata",
  });
  assert.throws(
    () =>
      parseBlobMetadata([first, second], `${second} blob 1\n${first} blob 1\n`),
    { name: "SetupError", message: "Invalid Git blob metadata" },
  );
});

test("a malformed second blob invalidates the entire batch", () => {
  const first = "a".repeat(40);
  const second = "b".repeat(40);
  const entries = [
    { hash: first, size: 1 },
    { hash: second, size: 2 },
  ];
  const read = (tail) =>
    parseBlobBatch(entries, Buffer.from(`${first} blob 1\nx\n${tail}`));
  const header = `${second} blob 2\n`;
  for (const [name, tail] of [
    ["wrong hash", `${first} blob 2\nyz\n`],
    ["truncated body", `${header}y\n`],
    ["missing newline", `${header}yz`],
    ["wrong separator", `${header}yz `],
  ]) {
    assert.throws(() => read(tail), SetupError, name);
  }
  assert.throws(() => read(`${header}yz\nextra`), {
    name: "SetupError",
    message: "Unexpected Git blob batch bytes",
  });
});

test("a committed blob at exactly 64 MiB is readable byte for byte", () =>
  withRepo((repo) => {
    assert.equal(gitOutputLimit, 64 * 1024 * 1024);
    const bytes = Buffer.alloc(gitOutputLimit, 65);
    write(repo, "boundary.bin", bytes);
    commit(repo);
    const [actual] = readGitBlobs(repo, [hash(repo, "boundary.bin")]);
    assert.ok(bytes.equals(actual));
  }));

test("batch splitting and the large-object path retain every requested byte", () =>
  withRepo((repo) => {
    const small = Buffer.alloc(9 * 1024 * 1024, 65);
    const large = Buffer.alloc(17 * 1024 * 1024, 66);
    write(repo, "small.txt", small);
    write(repo, "large.txt", large);
    commit(repo);
    const a = hash(repo, "small.txt"),
      b = hash(repo, "large.txt");
    assert.deepEqual(
      [...readGitBlobs(repo, [a, a, b, a])],
      [small, small, large, small],
    );
  }));
