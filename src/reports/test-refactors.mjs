import { createHash } from "node:crypto";
import ts from "typescript";
import { SetupError, SourceParseError } from "../git/commands.mjs";
import { comparePaths } from "./scope.mjs";
import {
  countLabel,
  renderCoverage,
  reviewMetadata,
  reviewSources,
} from "./review-sources.mjs";

const directTest = /^(?:it|test)(?:\.(?:concurrent|sequential))?$/u;
const booleanKinds = [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword];

function literalType(node) {
  if (ts.isStringLiteralLike(node)) return "string";
  if (ts.isNumericLiteral(node)) return "number";
  if (ts.isBigIntLiteral(node)) return "bigint";
  if (booleanKinds.includes(node.kind)) return "boolean";
  return null;
}

// Preserve the whole key expression, including assertions and parentheses.
function keepLiterals(parent, child) {
  return (
    ts.isComputedPropertyName(parent) ||
    ts.isLiteralTypeNode(parent) ||
    (ts.isElementAccessExpression(parent) &&
      parent.argumentExpression === child) ||
    parent.propertyName === child ||
    (parent.name === child && literalType(child) !== null)
  );
}

function fingerprint(node, source, normalize) {
  const hash = createHash("sha256");
  function visit(child, exact) {
    const type = !exact && literalType(child);
    if (type) {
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
    for (const part of children)
      visit(part, exact || keepLiterals(child, part));
  }
  visit(node, !normalize);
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
  if (!Array.isArray(source.parseDiagnostics))
    throw new SetupError("TypeScript parse diagnostics unavailable");
  if (source.parseDiagnostics.length)
    throw new SourceParseError(
      `Cannot parse test source ${JSON.stringify(path)}`,
    );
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

function groupReason(kind, identical) {
  if (kind === "test")
    return identical ? "identical-test-body" : "same-test-body-shape";
  return identical ? "identical-fixture" : "same-fixture-shape";
}

// In a mixed group, point copies at the first matching occurrence. Keep
// fingerprints internal and use one-based positions in the displayed order.
function groupLocations(group, distinct) {
  if (distinct === 1 || distinct === group.length)
    return group.map((item) => item.location);
  const first = new Map();
  return group.map(({ exact, location }, index) => {
    if (first.has(exact)) return { ...location, sameAs: first.get(exact) };
    first.set(exact, index + 1);
    return location;
  });
}

function groupsFor(buckets, kind, path) {
  return [...buckets.values()]
    .filter(
      (group) => !path || group.some((item) => item.location.path === path),
    )
    .flatMap((group) => {
      if (group.length < 2) return [];
      const files = new Set(group.map((item) => item.location.path)).size;
      const dedicated = group.length >= 3;
      if (kind === "fixture" && files === 1 && !dedicated) return [];
      const exactShapes = new Set(group.map((item) => item.exact)).size;
      const occurrences = groupLocations(group, exactShapes);
      return [
        {
          reason: groupReason(kind, exactShapes === 1),
          files,
          dedicated,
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

export function testGroups() {
  const buckets = { test: new Map(), fixture: new Map() };
  return {
    add(path, text) {
      for (const item of sourceCandidates(path, text)) {
        const groups = buckets[item.kind];
        if (!groups.has(item.key)) groups.set(item.key, []);
        groups.get(item.key).push(item);
      }
    },
    finish(focus) {
      return {
        tests: groupsFor(buckets.test, "test", focus),
        fixtures: groupsFor(buckets.fixture, "fixture", focus),
      };
    },
  };
}

export function collectTestSource(groups, { path, text }, unparsed) {
  try {
    groups.add(path, text);
  } catch (error) {
    if (!(error instanceof SourceParseError)) throw error;
    unparsed.push({ path, check: "test-structure" });
  }
}

export function reportTestRefactors(directory, focus) {
  const review = reviewSources(directory, focus, true);
  const groups = testGroups();
  const { unparsed } = review;
  for (const entry of review.sources)
    collectTestSource(groups, entry, unparsed);
  return {
    schemaVersion: 1,
    command: "report-test-refactors",
    ...reviewMetadata(review),
    ...groups.finish(review.focus),
  };
}

// Keep copy references in the same order as JSON. The first matching range
// can be beyond the preview even though the group contains the requested file.
export function previewGroup(group, focus, limit) {
  const { occurrences } = group;
  const preview = {
    ...group,
    count: occurrences.length,
    occurrences: occurrences.slice(0, limit),
  };
  if (!focus) return preview;
  const local = occurrences.filter(({ path }) => path === focus);
  if (local.length === 0) return { ...preview, focusCount: 0 };
  const { start, end } = local[0];
  return {
    ...preview,
    focusCount: local.length,
    firstInFocus: { path: focus, start, end },
  };
}

export function renderCategory(key, rows, focus, rangeLimit) {
  const visible = rows.slice(0, 12);
  const suffix =
    rows.length > visible.length ? ", showing " + visible.length : "";
  return [
    key + " (" + rows.length + suffix + ")",
    ...visible.map((row) =>
      JSON.stringify(
        row.occurrences ? previewGroup(row, focus, rangeLimit) : row,
      ),
    ),
  ];
}

export function renderTestRefactors(report) {
  return [
    `Test refactor candidates at ${report.commit} (informational)`,
    ...renderCoverage(report),
    `Found ${countLabel(report.tests.length, "test group")} and ${countLabel(report.fixtures.length, "fixture group")}.`,
    ...renderCategory("tests", report.tests, report.focus, 6),
    ...renderCategory("fixtures", report.fixtures, report.focus, 6),
    "Use --json for all groups and ranges. Review behavior before consolidating.",
  ].join("\n");
}
