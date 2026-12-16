import { resolve } from "node:path";
import {
  assertRepository,
  resolveCommit,
  SetupError,
  sourcePath,
} from "../git/commands.mjs";
import { loadPolicySelection } from "../git/comparison.mjs";
import { treeEntries } from "../git/paths.mjs";
import { readSources } from "./review-sources.mjs";
import { matchesScope, effectiveCheck } from "../config/resolve.mjs";
import { sizeTarget } from "../refactor-guidance.mjs";
import { physicalLines } from "../scanners/file-size.mjs";

function regularFile(entry, path, revision) {
  if (!entry || entry.type !== "blob" || entry.mode === "120000")
    throw new SetupError(
      `Expected a committed regular file at ${revision} for ${JSON.stringify(path)}`,
    );
  return entry;
}

function triggerCheck(entry, policy) {
  const check = effectiveCheck(policy, "file-size", entry.path);
  if (check.mode === "off" || !matchesScope(policy, "file-size", entry.path))
    throw new SetupError("Split path is outside the enabled file-size scope");
  return check;
}

function identifyOutputs(repo, commit, path, others) {
  const outputs = new Map(
    treeEntries(repo, commit).map((entry) => [entry.path, entry]),
  );
  const paths = others.map(sourcePath);
  if (paths.includes(path) || new Set(paths).size !== paths.length)
    throw new SetupError(
      "List each additional destination once, excluding the original path",
    );
  if (outputs.has(path)) paths.unshift(path);
  if (!paths.length)
    throw new SetupError("A removed file needs at least one --destination");
  return paths.map((p) => regularFile(outputs.get(p), p, "HEAD"));
}

// The triggering revision is explicit. A merge base could predate the oversized file.
export function verifySplit(options) {
  if (!options.base || !options.path)
    throw new SetupError("verify-split requires --base and --path");
  const repo = assertRepository(resolve(options.repo));
  const base = resolveCommit(repo, options.base),
    commit = resolveCommit(repo, "HEAD");
  const path = sourcePath(options.path);
  const { active } = loadPolicySelection({
    repo,
    baselineSha: base,
    currentTree: base,
  });
  const original = regularFile(
    treeEntries(repo, base).find((entry) => entry.path === path),
    path,
    "the base",
  );
  const { maxLines } = triggerCheck(original, active).thresholds;
  const targetBelow = sizeTarget(maxLines);
  if (!targetBelow)
    throw new SetupError(
      "verify-split supports only the standard 1,000-line cap. This path uses a cap of " +
        maxLines +
        " lines.",
    );
  const named = options.destinations ?? [];
  const outputs = identifyOutputs(repo, commit, path, named);
  const sources = readSources(repo, [original, ...outputs]);
  const count = () => physicalLines(sources.next().value.text);
  const lines = count();
  if (lines < maxLines)
    throw new SetupError(
      "The original file has " +
        lines +
        " physical lines, below the standard 1,000-line cap.",
    );
  const destinations = outputs.map((entry) => {
    const measured = count();
    return {
      path: entry.path,
      lines: measured,
      passed: measured < targetBelow,
    };
  });
  return {
    schemaVersion: 1,
    command: "verify-split",
    base,
    commit,
    original: { path, lines },
    targetBelow,
    destinationsNamed: named.length,
    destinations,
    passed: destinations.every((row) => row.passed),
  };
}

export function renderSplit(report) {
  return [
    "Original " + JSON.stringify(report.original) + " at " + report.base,
    "Each listed destination must be below " +
      report.targetBelow +
      " physical lines at " +
      report.commit +
      ".",
    report.destinationsNamed === 0
      ? "Only the original file was checked. If code moved, add --destination for each file that received it."
      : "Check the diff for any other files that received code.",
    ...report.destinations.map((row) => JSON.stringify(row)),
  ].join("\n");
}
