// Used by the GitHub Action before installing scanner dependencies.
import { sourcePath } from "./git/commands.mjs";

/** The eight supported complexity/file-size source extensions, without scope or mode. */
export function isJsTsPath(path) {
  return /\.(?:[cm]?[jt]s|[jt]sx)$/u.test(sourcePath(path));
}

// Generic diagnostic classification adapted from Perkcord. See docs/provenance.md.
const TEST_RE =
  /(\.test\.|\.spec\.|\.stories\.|\/(?:tests?|test-utils|__tests__|e2e|fixtures?)\/|\/[^/]*fixtures?\.[^/]+$)/iu;
export const isTestPath = (path) => TEST_RE.test(`/${path}`);
export const isTestSourcePath = (path) => isJsTsPath(path) && isTestPath(path);
