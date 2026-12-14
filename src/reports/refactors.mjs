import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeLinter, lintSource } from "../complexity/identity.mjs";
import { physicalLines } from "../scanners/file-size.mjs";
import { reviewSources } from "./review-sources.mjs";
import { testGroups } from "./test-refactors.mjs";
import { isExtreme, sizeTarget } from "../refactor-guidance.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const rank = (row) => Math.max(row.cyclomatic, row.cognitive);

function sizeFinding({ text, path, size }) {
  const lines = physicalLines(text);
  const { maxLines } = size.thresholds;
  if (lines < maxLines) return null;
  return {
    path,
    lines,
    maxLines,
    mode: size.mode,
    targetBelow: sizeTarget(maxLines),
    dedicated: true,
  };
}

async function complexityFindings(linter, repo, { path, text, complexity }) {
  const { mode, thresholds } = complexity;
  const functions = await lintSource(linter, text, join(repo, path));
  return functions
    .filter(
      (f) =>
        f.cyclomatic > thresholds.cyclomatic ||
        f.cognitive > thresholds.cognitive,
    )
    .map(({ start, end, cyclomatic, cognitive }) => ({
      path,
      start,
      end,
      cyclomatic,
      cognitive,
      thresholds,
      mode,
      dedicated: isExtreme({ cyclomatic, cognitive }),
    }));
}

export async function reportRefactors(directory, focus) {
  const review = reviewSources(directory, focus);
  const groups = testGroups(true);
  const size = [],
    complexity = [];
  let linter;
  for (const entry of review.sources) {
    if (entry.structural) groups.add(entry.path, entry.text);
    if (review.focus && review.focus !== entry.path) continue;
    if (entry.size) {
      const finding = sizeFinding(entry);
      if (finding) size.push(finding);
    }
    if (entry.complexity) {
      linter ??= makeLinter(review.repo, root);
      complexity.push(
        ...(await complexityFindings(linter, review.repo, entry)),
      );
    }
  }
  return {
    schemaVersion: 1,
    command: "report-refactors",
    commit: review.commit,
    focus: review.focus,
    files: review.files,
    size: size.sort((a, b) => b.lines - a.lines),
    complexity: complexity.sort((a, b) => rank(b) - rank(a)),
    ...groups.finish(review.focus),
  };
}

export function renderRefactors(report) {
  const lines = [
    "Refactor candidates at " + report.commit + " (informational)",
    "Read " +
      report.files +
      " committed files. Use the quality-refactor skill for dedicated findings.",
  ];
  for (const key of ["size", "complexity", "fixtures", "tests"]) {
    const rows = report[key];
    lines.push(key + " (" + rows.length + ")");
    for (const row of rows.slice(0, 12)) {
      lines.push(
        JSON.stringify(
          row.occurrences
            ? {
                ...row,
                count: row.occurrences.length,
                occurrences: row.occurrences.slice(0, 5),
              }
            : row,
        ),
      );
    }
  }
  lines.push(
    "Use --json for all ranges. Check behavior before combining similar tests.",
  );
  return lines.join("\n");
}
