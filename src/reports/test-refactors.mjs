import { createHash } from "node:crypto";
import ts from "typescript";
import { matchesScope } from "../config/resolve.mjs";
import { loadPolicySelection } from "../git/comparison.mjs";
import { git, resolveCommit, SetupError } from "../git/commands.mjs";
import { assertRepository, sourcePath, treeEntries } from "../git/paths.mjs";
import { comparePaths, isTestSourcePath } from "./scope.mjs";

const directTest = /^(?:it|test)(?:\.(?:concurrent|sequential))?$/u;
const booleanKinds = [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];

function literalType(node) {
  if (ts.isStringLiteralLike(node)) return "string";
  if (ts.isNumericLiteral(node)) return "number";
  if (ts.isBigIntLiteral(node)) return "bigint";
  if (booleanKinds.includes(node.kind)) return "boolean";
  return null;
}

function fingerprint(node, source, normalize) {
  const hash = createHash("sha256");
  function visit(child) {
    const type = normalize && literalType(child);
    const isKey =
      child.parent?.name === child ||
      ts.isComputedPropertyName(child.parent ?? child) ||
      ts.isLiteralTypeNode(child.parent ?? child);
    if (type && !isKey) {
      hash.update(JSON.stringify(["literal", type]));
      return;
    }
    // Syntax tokens preserve operators, modifiers and declaration kinds.
    const children = child
      .getChildren(source)
      .filter((part) => !ts.isJSDoc(part));
    hash.update(
      JSON.stringify(
        children.length
          ? [child.kind, children.length]
          : [child.kind, child.getText(source)],
      ),
    );
    for (const part of children) visit(part);
  }
  visit(node);
  return hash.digest("hex");
}

function fixtureContext(node, source) {
  const parent = node.parent;
  if (ts.isVariableDeclaration(parent)) return parent.name.getText(source);
  if (!ts.isCallExpression(parent)) return null;
  const argumentIndex = parent.arguments.indexOf(node);
  const previous = parent.arguments[argumentIndex - 1];
  const discriminator =
    previous &&
    (ts.isStringLiteralLike(previous) ||
      ts.isPropertyAccessExpression(previous) ||
      ts.isIdentifier(previous))
      ? previous.getText(source)
      : "";
  return JSON.stringify([
    parent.expression.getText(source),
    argumentIndex,
    discriminator,
  ]);
}

function testBody(node, source) {
  if (
    !ts.isCallExpression(node) ||
    !directTest.test(node.expression.getText(source))
  )
    return null;
  const [title, callback] = node.arguments;
  if (!title || !ts.isStringLiteralLike(title) || !callback) return null;
  if (!ts.isArrowFunction(callback) && !ts.isFunctionExpression(callback))
    return null;
  return ts.isBlock(callback.body) && callback.body.statements.length >= 3
    ? callback.body
    : null;
}

function sourceCandidates(path, text) {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  if (source.parseDiagnostics.length)
    throw new SetupError(`Cannot parse test source ${JSON.stringify(path)}`);
  const candidates = [];
  const line = (position) =>
    source.getLineAndCharacterOfPosition(position).line + 1;
  function add(kind, node, startNode, context) {
    const start = line(startNode.getStart(source));
    const end = line(startNode.end - 1);
    if (end - start < (kind === "test" ? 6 : 5)) return;
    candidates.push({
      kind,
      key: JSON.stringify([context, fingerprint(node, source, true)]),
      exact: fingerprint(node, source, false),
      location: { path, start, end },
    });
  }
  function visit(node) {
    const body = testBody(node, source);
    if (body && ts.isExpressionStatement(node.parent)) {
      const suite = node.parent.parent.getStart(source);
      add("test", body, node, [
        path,
        suite,
        node.expression.getText(source),
        node.arguments[1].modifiers?.map((part) => part.kind),
      ]);
    }
    if (ts.isObjectLiteralExpression(node) && node.properties.length >= 4) {
      const context = fixtureContext(node, source);
      if (context) add("fixture", node, node, context);
    }
    node.forEachChild(visit);
  }
  visit(source);
  return candidates;
}

function groupsFor(buckets, kind, path) {
  return [...buckets.values()]
    .filter(
      (group) => !path || group.some((item) => item.location.path === path),
    )
    .flatMap((group) => {
      const exactShapes = new Set(group.map((item) => item.exact)).size;
      const files = new Set(group.map((item) => item.location.path)).size;
      if (kind === "test" ? exactShapes < 2 : files < 2) return [];
      const occurrences = group.map((item) => item.location);
      return [
        {
          reason:
            kind === "test"
              ? "same-test-body-shape"
              : exactShapes === 1
                ? "identical-fixture"
                : "same-fixture-shape",
          files,
          occurrences,
        },
      ];
    })
    .sort(
      (a, b) =>
        b.occurrences.length - a.occurrences.length ||
        comparePaths(a.occurrences[0].path, b.occurrences[0].path) ||
        a.occurrences[0].start - b.occurrences[0].start,
    );
}

/** Committed blobs only. No consumer configuration code or compiler program is loaded. */
export function reportTestRefactors(directory, focus) {
  const repo = assertRepository(directory);
  const commit = resolveCommit(repo, "HEAD");
  const { active } = loadPolicySelection({
    repo,
    baselineSha: commit,
    currentTree: commit,
  });
  const entries = treeEntries(repo, commit)
    .filter(
      ({ mode, type, path }) =>
        type === "blob" &&
        mode !== "120000" &&
        isTestSourcePath(path) &&
        matchesScope(active, "duplication", path),
    )
    .sort((a, b) => comparePaths(a.path, b.path));
  const path = focus === undefined ? null : sourcePath(focus);
  if (path && !entries.some((entry) => entry.path === path))
    throw new SetupError(
      "Focus path is not eligible committed JS/TS test source",
    );

  const buckets = { test: new Map(), fixture: new Map() };
  for (const entry of entries) {
    const text = git(repo, ["cat-file", "blob", entry.hash]);
    for (const item of sourceCandidates(entry.path, text)) {
      const groups = buckets[item.kind];
      if (!groups.has(item.key)) groups.set(item.key, []);
      groups.get(item.key).push(item);
    }
  }
  return {
    schemaVersion: 1,
    command: "report-test-refactors",
    commit,
    focus: path,
    files: entries.length,
    tests: groupsFor(buckets.test, "test", path),
    fixtures: groupsFor(buckets.fixture, "fixture", path),
  };
}

export function renderTestRefactors(report) {
  const groups = [...report.tests, ...report.fixtures];
  return [
    `Test refactor candidates at ${report.commit} (informational)`,
    `Scanned ${report.files} files. Found ${report.tests.length} test groups and ${report.fixtures.length} fixture groups.`,
    ...groups.slice(0, 20).map((group) =>
      JSON.stringify({
        ...group,
        count: group.occurrences.length,
        occurrences: group.occurrences.slice(0, 6),
      }),
    ),
    "Use --json for all ranges. Review behavior before consolidating.",
  ].join("\n");
}
