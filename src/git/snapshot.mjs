import { createHash } from "node:crypto";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { git, SetupError, resolveCommit, sourcePath } from "./commands.mjs";
import {
  enumerateSources,
  inspectPath,
  treeEntries,
  matchesSourceScope,
} from "./paths.mjs";
import {
  effectiveCheck,
  resolvePolicy,
  matchesGlobalScope,
  isJsTsPath,
} from "../config/resolve.mjs";
import { readSourceBlobs } from "./blobs.mjs";
import { workingEolProvenance, canonicalGitEol } from "./eol.mjs";
import { reportSourceSelected } from "../reports/scope.mjs";
const gates = ["duplication", "complexity", "file-size"];
function selected(policy, path, repo, tree = null) {
  return (
    reportSourceSelected(policy, path) ||
    gates.some(
      (gate) =>
        effectiveCheck(policy, gate, path).mode !== "off" &&
        matchesSourceScope(policy, gate, path, repo, tree),
    )
  );
}
function writeSource(destination, path, bytes) {
  const file = join(destination, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

function copyCommitted(repo, tree, paths, destination) {
  const hashes = new Map(
    treeEntries(repo, tree).map(({ path, hash }) => [path, hash]),
  );
  const files = paths.map((path) => ({ path, hash: hashes.get(path) }));
  for (const { entry, bytes } of readSourceBlobs(repo, files))
    writeSource(destination, entry.path, bytes);
}

function copyTree(comparison, tree, destination, policy) {
  const candidates = enumerateSources(comparison, tree);
  const renamedDestinations = new Map(
    [...comparison.renames].map(([next, old]) => [old, next]),
  );
  const paths = [];
  for (const path of candidates) {
    if (!tree && inspectPath(comparison.repo, path))
      throw new SetupError("Source changed while preparing snapshot");
    const renamedDestination =
      tree === comparison.baselineSha ? renamedDestinations.get(path) : null;
    const renamedBaseline =
      renamedDestination &&
      isJsTsPath(path) &&
      matchesGlobalScope(policy, path) &&
      selected(policy, renamedDestination, comparison.repo, comparison.treeSha);
    if (!selected(policy, path, comparison.repo, tree) && !renamedBaseline)
      continue;
    paths.push(path);
    if (!tree)
      writeSource(destination, path, readFileSync(join(comparison.repo, path)));
  }
  if (tree) copyCommitted(comparison.repo, tree, paths, destination);
  return { paths, excluded: candidates.excluded };
}
/** Exact source bytes only. No consumer executable configuration or Git metadata is copied. */
export function createSourceSnapshot(context) {
  if (context.comparison.workingTreeHash && !context.comparison.treeSha)
    assertWorkingIdentity(context.comparison);
  const root = mkdtempSync(join(tmpdir(), `quality-source-${process.pid}-`));
  try {
    const base = join(root, "base"),
      current = join(root, "current");
    mkdirSync(base);
    mkdirSync(current);
    const baseline = copyTree(
      context.comparison,
      context.comparison.baselineSha,
      base,
      context.policy,
    );
    const proposed = copyTree(
      context.comparison,
      context.comparison.treeSha,
      current,
      context.policy,
    );
    const eolProvenance = context.comparison.treeSha
      ? null
      : workingEolProvenance(context.comparison.repo, proposed.paths);
    if (context.comparison.workingTreeHash && !context.comparison.treeSha)
      assertWorkingIdentity(context.comparison);
    return {
      eolProvenance,
      root,
      base,
      current,
      paths: { base: baseline.paths, current: proposed.paths },
      excluded: { base: baseline.excluded, current: proposed.excluded },
      dispose() {
        rmSync(root, { recursive: true, force: true });
      },
    };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}
function hashBatch(repo, files) {
  let output;
  try {
    // Snapshot prefixes can put otherwise valid Windows paths beyond MAX_PATH.
    output = git(repo, [
      "-c",
      "core.longpaths=true",
      "hash-object",
      "--no-filters",
      "-w",
      "--",
      ...files,
    ]);
  } catch (cause) {
    // Preserve the OS error and path for unreadable inputs. Probe only on failure.
    for (const file of files) readFileSync(file);
    throw new SetupError("Git hash-object failed", { cause });
  }
  const hashes = output.trimEnd().split(/\r?\n/u);
  if (
    hashes.length !== files.length ||
    hashes.some((hash) => !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/u.test(hash))
  )
    throw new SetupError("Invalid snapshot hash batch");
  return hashes;
}

// Keep paths as separate arguments so tabs, quotes and newlines stay literal.
// Bound each invocation well below the Windows command-line limit.
function snapshotHashes(repo, directory, paths, normalizeEolPaths) {
  const scratch = normalizeEolPaths?.size
    ? mkdtempSync(join(repo, "eol-"))
    : null;
  const hashes = [];
  let batch = [],
    length = 0;
  const flush = () => {
    hashes.push(...hashBatch(repo, batch));
    if (scratch) {
      for (const file of batch) {
        if (dirname(file) === scratch) unlinkSync(file);
      }
    }
    batch = [];
    length = 0;
  };
  try {
    for (const path of paths) {
      let file = resolve(directory, sourcePath(path));
      if (normalizeEolPaths?.has(path)) {
        const bytes = readFileSync(file);
        if (bytes.includes("\r\n")) {
          file = resolve(scratch, String(hashes.length + batch.length));
          writeFileSync(file, canonicalGitEol(bytes));
        }
      }
      const cost = Buffer.byteLength(file) + 3;
      if (batch.length && length + cost > 8192) flush();
      batch.push(file);
      length += cost;
    }
    if (batch.length) flush();
    return hashes;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

/** Comparison blobs/index writes stay isolated. Local projections use captured
 * Git EOL provenance; source snapshots and the consumer index keep raw bytes. */
export function writeSnapshotTree(
  repo,
  directory,
  paths,
  normalizeEolPaths = null,
) {
  git(repo, ["read-tree", "--empty"]);
  const hashes = snapshotHashes(repo, directory, paths, normalizeEolPaths);
  const records = paths
    .map((path, index) => `100644 ${hashes[index]}\t${path}\0`)
    .join("");
  git(repo, ["update-index", "-z", "--index-info"], { input: records });
  return git(repo, ["write-tree"]).trim();
}

export async function withSourceSnapshot(context, callback) {
  const snapshot = createSourceSnapshot(context);
  try {
    return await callback(snapshot);
  } finally {
    snapshot.dispose();
  }
}

function configBytes(repo) {
  const reason = inspectPath(repo, "quality-ratchet.json");
  if (reason === "deleted") return null;
  if (reason)
    throw new SetupError("quality-ratchet.json must be a regular file");
  return readFileSync(join(repo, "quality-ratchet.json"));
}
/** Length prefixes keep arbitrary path/content boundaries unambiguous. */
export function workingIdentity(
  comparison,
  directory = null,
  capturedPaths = null,
  capturedEolProvenance = null,
) {
  if (resolveCommit(comparison.repo, "HEAD") !== comparison.headSha)
    throw new SetupError("HEAD changed. Rerun the quality check.");
  const policy = resolvePolicy();
  const paths =
    capturedPaths ??
    enumerateSources(comparison, null).filter((path) =>
      selected(policy, path, comparison.repo),
    );
  const hash = createHash("sha256");
  function add(value) {
    const bytes = Buffer.from(value);
    hash.update(`${bytes.length}:`);
    hash.update(bytes);
  }
  add(comparison.headSha);
  add(
    (capturedEolProvenance ?? workingEolProvenance(comparison.repo, paths))
      .identity,
  );
  for (const path of [...paths].sort()) {
    if (path === "quality-ratchet.json") continue;
    add(path);
    add(readFileSync(join(directory ?? comparison.repo, path)));
  }
  add("quality-ratchet.json");
  const config = directory
    ? capturedPaths.includes("quality-ratchet.json")
      ? readFileSync(join(directory, "quality-ratchet.json"))
      : null
    : configBytes(comparison.repo);
  add(config === null ? "absent" : "present");
  if (config !== null) add(config);
  return hash.digest("hex");
}
export function assertWorkingIdentity(comparison) {
  if (workingIdentity(comparison) !== comparison.workingTreeHash)
    throw new SetupError(
      "Working source or quality-ratchet.json changed. Rerun the quality check.",
    );
}
