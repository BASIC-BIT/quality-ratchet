import { effectiveCheck, matchesScope } from "../config/resolve.mjs";
import { loadPolicySelection } from "../git/comparison.mjs";
import { gitOutputLimit, resolveCommit, SetupError } from "../git/commands.mjs";
import { assertRepository, sourcePath, treeEntries } from "../git/paths.mjs";
import { readGitBlobs } from "../git/blobs.mjs";
import { comparePaths, isTestSourcePath } from "./scope.mjs";

const blobLimit = `${gitOutputLimit / (1024 * 1024)} MiB`;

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
    const { value } = blobs.next();
    return value === null ? null : value.toString("utf8");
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

function recordOversized(entry, focus, unparsed) {
  const { path } = entry;
  const skip = (check) =>
    unparsed.push({ path, check, reason: "oversized-blob" });
  if (entry.structural) skip("test-structure");
  if (focus && path !== focus) return;
  if (entry.size) skip("file-size");
  if (entry.complexity) skip("complexity");
}

export function* readSources(repo, entries, { focus, unparsed } = {}) {
  const blobs = readGitBlobs(
    repo,
    entries.map((entry) => entry.hash),
  );
  for (const entry of entries) {
    const text = sourceText(blobs, entry);
    if (text !== null) yield { ...entry, text };
    else if (unparsed) recordOversized(entry, focus, unparsed);
    else
      throw new SetupError(
        `Committed source ${JSON.stringify(entry.path)} exceeds the ${blobLimit} read limit.`,
      );
  }
}

// A test focus still reads every eligible partner, but size and complexity
// measure only the focus file. Overrides can re-enable a check that defaults to off.
function reviewScope({ checks }, { all, entries, target, testsOnly }) {
  const local = target ? [target] : entries;
  const count = (check, files, field) => ({
    defaultMode: check.mode,
    eligibleFiles: files.filter((entry) => entry[field]).length,
  });
  const tests = count(checks.duplication, entries, "structural");
  if (target && !target.structural) {
    // Policy selection already ran for every path. No additional blobs are read.
    tests.eligibleFilesOutsideFocus = all.filter(
      (entry) => entry.structural,
    ).length;
  }
  return {
    ...(!testsOnly && {
      "file-size": count(checks.fileSize, local, "size"),
      complexity: count(checks.complexity, local, "complexity"),
    }),
    "test-structure": tests,
  };
}

function incompleteReason(item) {
  if (item.reason === "oversized-blob")
    return `Source exceeds the ${blobLimit} read limit at `;
  if (item.check === "test-structure") return "Cannot parse test source ";
  if (item.check === "file-size") return "Cannot measure file size for ";
  if (item.check === "complexity") return "Cannot measure complexity for ";
  return "Missing measurement for ";
}

// Bound the headline by failure type. A single oversized blob can leave
// several checks unmeasured, and the full list remains in unparsed.
function inventoryError(unparsed) {
  const examples = new Map();
  for (const item of unparsed) {
    const reason = incompleteReason(item);
    if (!examples.has(reason)) examples.set(reason, item.path);
  }
  const parts = ["Incomplete inventory."];
  if (unparsed.length > 1)
    parts.push(unparsed.length + " missing measurements.");
  for (const [reason, path] of examples) {
    parts.push(reason + JSON.stringify(path) + ".");
  }
  return parts.join(" ");
}

export function reviewMetadata({ commit, focus, files, scope, unparsed }) {
  const coverage = {};
  for (const [check, plan] of Object.entries(scope)) {
    const missing = unparsed.filter((item) => item.check === check).length;
    coverage[check] = { ...plan, measuredFiles: plan.eligibleFiles - missing };
  }
  const metadata = { commit, focus, files, coverage };
  if (!unparsed.length) return metadata;
  return {
    ...metadata,
    error: inventoryError(unparsed),
    strictExitCode: 2,
    unparsed,
  };
}

export function countLabel(count, singular) {
  return count + " " + singular + (count === 1 ? "" : "s");
}

export function renderCoverage({ coverage, unparsed, error, focus, files }) {
  const lines = Object.entries(coverage).map(
    ([check, { measuredFiles, eligibleFiles, defaultMode }]) =>
      `${check} measured ${measuredFiles} of ${countLabel(eligibleFiles, "eligible file")} (default mode ${defaultMode}).`,
  );
  if (focus) {
    lines.unshift("Focused on " + JSON.stringify(focus) + ".");
    const outside = coverage["test-structure"]?.eligibleFilesOutsideFocus;
    if (outside > 0)
      lines.push(
        "The focused path is outside test-structure scope. Omit --path to check " +
          countLabel(outside, "eligible test source") +
          ".",
      );
    else if (outside === 0)
      lines.push(
        "No test sources are eligible in this commit under the current policy.",
      );
  }
  lines.unshift("Read " + countLabel(files, "committed file") + ".");
  if (unparsed?.length) {
    lines.unshift(error ?? inventoryError(unparsed));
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
  const unparsed = [];
  return {
    repo,
    commit,
    focus: path,
    files: entries.length,
    scope: reviewScope(active, { all, entries, target, testsOnly }),
    unparsed,
    sources: readSources(repo, entries, { focus: path, unparsed }),
  };
}
