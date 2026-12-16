import test from "node:test";
import assert from "node:assert/strict";
import {
  parseBlobBatch,
  parseBlobMetadata,
  readGitBlobs,
} from "../src/git/blobs.mjs";
import { gitOutputLimit, SetupError } from "../src/git/commands.mjs";
import {
  git,
  write,
  commit,
  commitBlobs,
  repeatedBytes,
  withRepo,
} from "./helpers/repo.mjs";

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
  withRepo(async (repo) => {
    assert.equal(gitOutputLimit, 64 * 1024 * 1024);
    await commitBlobs(repo, {
      "boundary.bin": repeatedBytes(gitOutputLimit, 65),
    });
    const [actual] = readGitBlobs(repo, [hash(repo, "boundary.bin")]);
    assert.equal(actual.length, gitOutputLimit);
    assert.ok(actual.every((byte) => byte === 65));
  }));

test("batch splitting and the large-object path retain every requested byte", () =>
  withRepo(async (repo) => {
    const small = 9 * 1024 * 1024;
    const large = 17 * 1024 * 1024;
    await commitBlobs(repo, {
      "small.txt": repeatedBytes(small, 65),
      "large.txt": repeatedBytes(large, 66),
    });
    const a = hash(repo, "small.txt"),
      b = hash(repo, "large.txt");
    const actual = Array.from(readGitBlobs(repo, [a, a, b, a]), (bytes) => {
      const first = bytes[0];
      assert.ok(bytes.every((byte) => byte === first));
      return [bytes.length, first];
    });
    assert.deepEqual(actual, [
      [small, 65],
      [small, 65],
      [large, 66],
      [small, 65],
    ]);
  }));
