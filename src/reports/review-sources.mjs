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

// A test focus still reads every eligible partner, but size and complexity
// measure only the focus file. Overrides can re-enable a check that defaults to off.
function reviewScope({ checks }, entries, target, testsOnly) {
  const local = target ? [target] : entries;
  const count = (check, files, field) => ({
    defaultMode: check.mode,
    eligibleFiles: files.filter((entry) => entry[field]).length,
  });
  return {
    ...(!testsOnly && {
      "file-size": count(checks.fileSize, local, "size"),
      complexity: count(checks.complexity, local, "complexity"),
    }),
    "test-structure": count(checks.duplication, entries, "structural"),
  };
}

export function reviewMetadata({ commit, focus, files, scope }, unparsed) {
  const coverage = {};
  for (const [check, plan] of Object.entries(scope)) {
    const missing = unparsed.filter((item) => item.check === check).length;
    coverage[check] = { ...plan, measuredFiles: plan.eligibleFiles - missing };
  }
  const metadata = { commit, focus, files, coverage };
  if (!unparsed.length) return metadata;
  const first = unparsed[0];
  const reason =
    first.check === "test-structure"
      ? "Cannot parse test source "
      : "Cannot measure complexity for ";
  return {
    ...metadata,
    error: "Incomplete inventory. " + reason + JSON.stringify(first.path) + ".",
    strictExitCode: 2,
    unparsed,
  };
}

export function renderCoverage({ coverage, unparsed, error, focus }) {
  const lines = Object.entries(coverage).map(
    ([check, { measuredFiles, eligibleFiles, defaultMode }]) =>
      `${check} measured ${measuredFiles} of ${eligibleFiles} eligible files (default mode ${defaultMode}).`,
  );
  if (focus) lines.unshift("Focused on " + JSON.stringify(focus) + ".");
  if (unparsed) {
    lines.unshift(error);
    lines.push("Unparsed checks (" + unparsed.length + ")");
    for (const row of unparsed.slice(0, 12)) lines.push(JSON.stringify(row));
  }
  return lines;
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
    scope: reviewScope(active, entries, target, testsOnly),
    sources: readSources(repo, entries),
  };
}
