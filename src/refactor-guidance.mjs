import { isTestSourcePath } from "./source-paths.mjs";

// Recommendations for the local review workflow. Neither changes the strict verdict.
export const sizeTarget = (cap) => (cap === 1000 ? 800 : undefined);
export const isExtreme = ({ cyclomatic, cognitive }) =>
  Math.max(cyclomatic, cognitive) > 50;

export function refactorGuidance(scan) {
  const blocking = (scan.report?.findings ?? []).filter(
    (row) => row.mode === "ratchet",
  );
  if (!blocking.length) return null;
  if (
    scan.name === "file-size" &&
    blocking.some((row) => sizeTarget(row.thresholds.maxLines))
  )
    return "For a blocking 1,000-line finding, use the quality-refactor skill to bring the original and split files below 800 lines.";
  if (scan.name === "complexity")
    return blocking.some(isExtreme)
      ? "Use the quality-refactor skill for a dedicated pass on the extreme function, even in a short file. Bring both scores within their configured limits."
      : "Use the quality-refactor skill to bring both complexity scores within their configured limits.";
  if (
    scan.name === "duplication" &&
    blocking.some(({ a, b }) =>
      [a, b].some((path) => path && isTestSourcePath(path)),
    )
  )
    return "Use report-refactors and the quality-refactor skill to review related test cases and repeated setup before extracting fixtures.";
  return null;
}
