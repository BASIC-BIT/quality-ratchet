import { git, SetupError } from "./commands.mjs";

// Leave headroom below Git's 64 MiB output limit for batch headers.
const batchBytes = 16 * 1024 * 1024;
const fullHash = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u;

function blobInfo(repo, hashes) {
  if (hashes.some((hash) => !fullHash.test(hash)))
    throw new SetupError("Expected full Git blob hashes");
  const lines = git(repo, ["cat-file", "--batch-check"], {
    input: hashes.join("\n") + "\n",
  })
    .trimEnd()
    .split("\n");
  if (lines.length !== hashes.length)
    throw new SetupError("Incomplete Git blob metadata");
  return lines.map((line, index) => {
    const match = /^([a-f0-9]+) blob (\d+)$/u.exec(line);
    const size = Number(match?.[2]);
    if (!match || match[1] !== hashes[index] || !Number.isSafeInteger(size))
      throw new SetupError("Invalid Git blob metadata");
    return { hash: hashes[index], size };
  });
}

function readBatch(repo, entries) {
  const output = git(repo, ["cat-file", "--batch"], {
    encoding: null,
    input: entries.map(({ hash }) => hash).join("\n") + "\n",
  });
  let offset = 0;
  const blobs = entries.map(({ hash, size }) => {
    const header = Buffer.from(`${hash} blob ${size}\n`);
    const end = offset + header.length + size;
    if (
      !output.subarray(offset, offset + header.length).equals(header) ||
      output[end] !== 10
    )
      throw new SetupError("Invalid Git blob batch");
    const bytes = output.subarray(offset + header.length, end);
    offset = end + 1;
    return bytes;
  });
  if (offset !== output.length)
    throw new SetupError("Unexpected Git blob batch bytes");
  return blobs;
}

/** Preserve requested order and exact bytes while bounding each batch's memory. */
export function* readGitBlobs(repo, hashes) {
  if (hashes.length === 0) return;
  let batch = [],
    size = 0;
  for (const entry of blobInfo(repo, hashes)) {
    const cost = entry.size + entry.hash.length + 40;
    if (size + cost > batchBytes && batch.length) {
      yield* readBatch(repo, batch);
      batch = [];
      size = 0;
    }
    if (cost > batchBytes) {
      // Keep the existing per-object limit for large individual files.
      yield git(repo, ["cat-file", "blob", entry.hash], { encoding: null });
    } else {
      batch.push(entry);
      size += cost;
    }
  }
  if (batch.length) yield* readBatch(repo, batch);
}

/** Hash raw files from the isolated snapshot. Use argv so even newlines are
 * literal, and bound every batch for Windows. Git returns IDs in input order. */
export function writeGitBlobs(repo, files) {
  const hashes = [];
  let batch = [],
    bytes = 0;
  function flush() {
    if (!batch.length) return;
    const output = git(repo, [
      // The absolute snapshot prefix can push a valid checkout path past MAX_PATH.
      ...(process.platform === "win32" ? ["-c", "core.longpaths=true"] : []),
      "hash-object",
      "--no-filters",
      "-w",
      "--",
      ...batch,
    ]);
    const ids = output.trimEnd().split("\n");
    if (ids.length !== batch.length || ids.some((id) => !fullHash.test(id)))
      throw new SetupError("Invalid snapshot blob hashes");
    hashes.push(...ids);
    batch = [];
    bytes = 0;
  }
  for (const file of files) {
    const size = Buffer.byteLength(file) + 3;
    if (bytes + size > 8192) flush();
    batch.push(file);
    bytes += size;
  }
  flush();
  return hashes;
}
