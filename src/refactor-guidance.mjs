import { isTestSourcePath } from "./source-paths.mjs";

// Recommendations for the local review workflow. Neither changes the strict verdict.
export const sizeTarget = (cap) => (cap === 1000 ? 800 : undefined);
export const isExtreme = ({ cyclomatic, cognitive }) =>
  Math.max(cyclomatic, cognitive) > 50;

export const skillPath = ".agents/skills/quality-refactor/SKILL.md";
export const skillLocation = `Use ${skillPath} in the BASIC-BIT/quality-ratchet checkout at the same revision as this tool.`;

export function refactorInstructions(scanners) {
  const hints = scanners.map(refactorGuidance).filter(Boolean);
  return hints.length ? [...hints, skillLocation] : [];
}

export function refactorGuidance(scan) {
  const blocking = (scan.report?.findings ?? []).filter(
    (row) => row.mode === "ratchet",
  );
  if (!blocking.length) return null;
  if (
    scan.name === "file-size" &&
    blocking.some((row) => sizeTarget(row.thresholds?.maxLines))
  )
    return "For a blocking 1,000-line finding, bring the original and split files below 800 lines.";
  if (scan.name === "complexity")
    return blocking.some(isExtreme)
      ? "Give functions scoring above 50 a dedicated pass, even in a short file. Bring both scores within their configured limits."
      : "Bring both complexity scores within their configured limits.";
  if (
    scan.name === "duplication" &&
    blocking.some(({ a, b }) =>
      [a, b].some((path) => path && isTestSourcePath(path)),
    )
  )
    return "Review related cases and repeated setup before extracting fixtures. From the tool checkout, run node bin/quality-ratchet.mjs report-refactors --repo /path/to/app.";
  return null;
}
