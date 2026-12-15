import { effectiveCheck, matchesScope } from "../config/resolve.mjs";
import { loadPolicySelection } from "../git/comparison.mjs";
import { resolveCommit, SetupError } from "../git/commands.mjs";
import { assertRepository, sourcePath, treeEntries } from "../git/paths.mjs";
import { readGitBlobs } from "../git/blobs.mjs";
import { comparePaths, isTestSourcePath } from "./scope.mjs";

function selected(policy, gate, path) {
  if (!matchesScope(policy, gate, path)) return null;
  const check = effectiveCheck(policy, gate, path);
  return check.mode === "off" ? null : check;
}

function planFile(policy, entry, testsOnly) {
  if (entry.type !== "blob" || entry.mode === "120000") return null;
  const { hash, path } = entry;
  const structural =
    isTestSourcePath(path) && !!selected(policy, "duplication", path);
  const size = testsOnly ? null : selected(policy, "file-size", path);
  const complexity = testsOnly ? null : selected(policy, "complexity", path);
  if (!size && !complexity && !structural) return null;
  return { path, hash, structural, size, complexity };
}

function sourceText(blobs, { path, hash }) {
  try {
    return blobs.next().value.toString("utf8");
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

export function* readSources(repo, entries) {
  const blobs = readGitBlobs(
    repo,
    entries.map((entry) => entry.hash),
  );
  for (const entry of entries)
    yield { ...entry, text: sourceText(blobs, entry) };
}

/** Pin source and policy to the same immutable commit. A test focus needs partners anywhere in scope. */
export function reviewSources(directory, focus, testsOnly = false) {
  const repo = assertRepository(directory);
  const commit = resolveCommit(repo, "HEAD");
  const { active } = loadPolicySelection({
    repo,
    baselineSha: commit,
    currentTree: commit,
  });
  const path = focus === undefined ? null : sourcePath(focus);
  const all = treeEntries(repo, commit)
    .map((entry) => planFile(active, entry, testsOnly))
    .filter(Boolean)
    .sort((a, b) => comparePaths(a.path, b.path));
  const target = all.find((entry) => entry.path === path);
  if (path && !target)
    throw new SetupError(
      testsOnly
        ? "Focus path is not eligible committed JS/TS test source"
        : "Focus path is not eligible committed JS/TS source",
    );
  const entries = target
    ? all.filter(
        (entry) => entry === target || (target.structural && entry.structural),
      )
    : all;
  return {
    repo,
    commit,
    focus: path,
    files: entries.length,
    sources: readSources(repo, entries),
  };
}
