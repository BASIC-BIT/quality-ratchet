// Generic diagnostic classification adapted from Perkcord. See docs/provenance.md.
import { matchesScope } from "../config/resolve.mjs";
import { isTestSourcePath } from "../source-paths.mjs";
export { isTestPath, isTestSourcePath } from "../source-paths.mjs";
export function reportSourceSelected(policy, path) {
  return (
    isTestSourcePath(path) &&
    ((policy.reports.testSize.enabled &&
      matchesScope(policy, "file-size", path)) ||
      (policy.reports.testDebt && matchesScope(policy, "duplication", path)))
  );
}
export const comparePaths = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
