export function sizeRefactorGuidance(scan) {
  if (scan.name !== "file-size") return null;
  const findings = scan.report?.findings ?? [];
  if (
    !findings.some(
      (finding) =>
        finding.mode === "ratchet" && finding.thresholds.maxLines === 1000,
    )
  )
    return null;
  return "For a blocking 1,000-line finding, use the quality-refactor skill to bring the file below 800 lines.";
}
