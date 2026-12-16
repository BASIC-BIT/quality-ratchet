import { git, gitOutputLimit, SetupError } from "./commands.mjs";

// Leave headroom below Git's 64 MiB output limit for batch headers.
const batchBytes = 16 * 1024 * 1024;

function blobInfo(repo, hashes) {
  if (hashes.some((hash) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(hash)))
    throw new SetupError("Expected full Git blob hashes");
  const output = git(repo, ["cat-file", "--batch-check"], {
    input: hashes.join("\n") + "\n",
  });
  return parseBlobMetadata(hashes, output);
}

export function parseBlobMetadata(hashes, output) {
  const lines = output.trimEnd().split("\n");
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
  return parseBlobBatch(entries, output);
}

export function parseBlobBatch(entries, output) {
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

/** Yield exact bytes in order, or null for a known blob larger than the Git output limit. */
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
    if (entry.size > gitOutputLimit) {
      yield null;
    } else if (cost > batchBytes) {
      // A blob exactly at the limit still fits even if the runtime stops at equality.
      const bytes = git(repo, ["cat-file", "blob", entry.hash], {
        encoding: null,
        maxBuffer: entry.size + 1,
      });
      if (bytes.length !== entry.size)
        throw new SetupError("Invalid Git blob length");
      yield bytes;
    } else {
      batch.push(entry);
      size += cost;
    }
  }
  if (batch.length) yield* readBatch(repo, batch);
}

export const blobLimit = `${gitOutputLimit / (1024 * 1024)} MiB`;

function nextBlob(blobs, { path, hash }) {
  try {
    return blobs.next().value;
  } catch (cause) {
    if (!(cause instanceof SetupError)) throw cause;
    // The reader may fail on a whole batch. Name its start without blaming a specific file.
    throw new SetupError(
      "Unable to read committed sources starting at " +
        JSON.stringify(path) +
        " (blob " +
        hash +
        ").",
      { cause },
    );
  }
}

// Only diagnostic inventories can report a partial result and proceed past a large source.
export function* readSourceBlobs(
  repo,
  entries,
  { allowOversized = false } = {},
) {
  const blobs = readGitBlobs(
    repo,
    entries.map((entry) => entry.hash),
  );
  for (const entry of entries) {
    const bytes = nextBlob(blobs, entry);
    if (bytes === null && !allowOversized)
      throw new SetupError(
        `Committed source ${JSON.stringify(entry.path)} exceeds the ${blobLimit} read limit.`,
      );
    yield { entry, bytes };
  }
}
