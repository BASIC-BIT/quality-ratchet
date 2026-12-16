import { spawnSync } from "node:child_process";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { commit, toolRoot, withRepo, write } from "./helpers/repo.mjs";

const cli = (repo, args = []) =>
  spawnSync(
    process.execPath,
    [
      join(toolRoot, "bin/quality-ratchet.mjs"),
      "report-test-refactors",
      "--repo",
      repo,
      "--json",
      ...args,
    ],
    { encoding: "utf8" },
  );

function scenario(name, value, operator = "+") {
  return `it("${name}", () => {
  const input = ${value};
  const increment = 1;
  const result = input ${operator} increment;

  expect(result).toBe(3);
});`;
}

function fixture(method, secret) {
  return `${method}("users", {
  id: 1,
  name: "${secret}",
  active: true,
  role: "member",
});`;
}

test("groups test variants by suite and fixtures by usage, with range-only output", async () =>
  withRepo((repo) => {
    const path = "test/alpha.test.ts";
    const source = [
      scenario("private-first", 2),
      scenario("private-second", 3),
      scenario("operator", 4, "-"),
    ].join("\n");
    write(
      repo,
      path,
      source +
        '\ndescribe("other", () => {\n' +
        scenario("elsewhere", 5) +
        "\n});\n" +
        fixture("insert", "private-secret"),
    );
    write(repo, "test/beta.test.ts", fixture("insert", "private-other"));
    write(repo, "test/gamma.test.ts", fixture("replace", "private-other"));
    write(
      repo,
      "test/generated/out.test.ts",
      fixture("insert", "private-other"),
    );
    const sha = commit(repo);
    write(repo, path, "not the committed source");
    const result = cli(repo, ["--path", path]);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.doesNotMatch(result.stdout, /private-|operator|elsewhere/u);
    const report = JSON.parse(result.stdout);
    assert.equal(report.commit, sha);
    assert.equal(report.files, 3);
    assert.deepEqual(report.tests, [
      {
        reason: "same-test-body-shape",
        dedicated: false,
        files: 1,
        occurrences: [
          { path, start: 1, end: 7 },
          { path, start: 8, end: 14 },
        ],
      },
    ]);
    assert.equal(report.fixtures.length, 1);
    assert.equal(report.fixtures[0].reason, "same-fixture-shape");
    assert.equal(report.fixtures[0].dedicated, false);
    assert.deepEqual(
      report.fixtures[0].occurrences.map((entry) => entry.path),
      [path, "test/beta.test.ts"],
    );
    const unrelated = cli(repo, ["--path", "test/gamma.test.ts"]);
    assert.equal(unrelated.status, 0, unrelated.stdout);
    assert.deepEqual(JSON.parse(unrelated.stdout).fixtures, []);
    assert.equal(cli(repo, ["--path", "../alpha.test.ts"]).status, 2);
  }));

test("syntax errors exit two without returning source text", async () =>
  withRepo((repo) => {
    write(repo, "test/invalid.test.ts", "const privateValue = ???;");
    commit(repo);
    const result = cli(repo);
    assert.equal(result.status, 2);
    assert.match(JSON.parse(result.stdout).error, /Cannot parse test source/u);
    assert.doesNotMatch(result.stdout, /privateValue/u);
  }));

test("element keys distinguish test bodies but ordinary literal values can vary", () =>
  withRepo((repo) => {
    const path = "test/keys.test.ts";
    const lookup = (key, value) =>
      scenario(key + value, value).replace(
        "input + increment",
        'record["' + key + '"] + input + increment',
      );
    write(
      repo,
      path,
      [lookup("guildId", 2), lookup("userId", 2), lookup("guildId", 3)].join(
        "\n",
      ),
    );
    commit(repo);
    const report = cli(repo);
    assert.equal(report.status, 0, report.stdout);
    const groups = JSON.parse(report.stdout).tests;
    assert.deepEqual(
      groups.map((group) => group.occurrences.map((o) => o.start)),
      [[1, 15]],
    );
  }));

test("destructuring, computed keys and wrapped access preserve the key, not the value", () =>
  withRepo((repo) => {
    const variants = [
      (key) => 'const { "' + key + '": increment } = record;',
      (key) => 'const increment = record[("' + key + '" as const)];',
      (key) => 'const increment = Object.values({ [("' + key + '")]: 1 })[0];',
    ];
    const cases = variants.flatMap((line) =>
      [
        ["name", 2],
        ["id", 2],
        ["name", 3],
      ].map(([key, value]) =>
        scenario(key + value, value).replace("const increment = 1;", line(key)),
      ),
    );
    write(repo, "test/keys.test.ts", cases.join("\n"));
    commit(repo);
    const result = cli(repo);
    assert.equal(result.status, 0, result.stdout);
    assert.deepEqual(
      JSON.parse(result.stdout).tests.map((group) =>
        group.occurrences.map((o) => o.start),
      ),
      [
        [1, 15],
        [22, 36],
        [43, 57],
      ],
    );
  }));

test("identical test bodies with different titles appear once in their own suite", () =>
  withRepo((repo) => {
    const path = "test/copy.test.ts";
    const source = [
      scenario("private-first", 2),
      scenario("private-second", 2),
      scenario("private-third", 2),
      'describe("other", () => {',
      scenario("private-elsewhere", 2),
      "});",
    ];
    write(repo, path, source.join("\n"));
    commit(repo);
    const result = cli(repo);
    assert.equal(result.status, 0);
    assert.doesNotMatch(result.stdout, /private-/u);
    const { tests } = JSON.parse(result.stdout);
    assert.deepEqual(tests, [
      {
        reason: "identical-test-body",
        dedicated: true,
        files: 1,
        occurrences: [1, 8, 15].map((start) => ({
          path,
          start,
          end: start + 6,
        })),
      },
    ]);
  }));

test("a variant keeps repeated bodies and fixtures visible within one group", async () => {
  const { testGroups } = await import("../src/reports/test-refactors.mjs");
  const groups = testGroups();
  const values = [2, 2, 3, 3, 2, 4, 5, 6, 7, 7, 8, 7];
  const cases = values.map((v, i) => scenario("private-case-" + i, v));
  const fixtures = values.map((v) => fixture("insert", "private-value-" + v));
  const pair = [fixture("update", "one"), fixture("update", "two")];
  groups.add("test/mixed.test.ts", [...cases, ...fixtures, ...pair].join("\n"));
  const report = groups.finish();
  assert.equal(report.tests.length, 1);
  assert.equal(report.fixtures.length, 1);
  assert.equal(report.tests[0].reason, "same-test-body-shape");
  assert.equal(report.fixtures[0].reason, "same-fixture-shape");
  for (const group of [...report.tests, ...report.fixtures]) {
    assert.deepEqual(
      group.occurrences.map((row) => row.sameAs),
      [
        undefined,
        1,
        undefined,
        3,
        1,
        undefined,
        undefined,
        undefined,
        undefined,
        9,
        undefined,
        9,
      ],
    );
  }
  assert.doesNotMatch(JSON.stringify(report), /private-|[a-f0-9]{64}/u);
});

test("the text preview shows both categories when many test groups match", async () => {
  const { renderTestRefactors } =
    await import("../src/reports/test-refactors.mjs");
  const groups = (count, reason) =>
    Array.from({ length: count }, (_, index) => ({
      reason,
      occurrences: [{ path: "test/a.ts", start: index + 1, end: index + 2 }],
    }));
  const text = renderTestRefactors({
    commit: "abc",
    files: 1,
    coverage: {},
    tests: groups(21, "identical-test-body"),
    fixtures: groups(14, "same-fixture-shape"),
  });
  assert.match(text, /tests \(21, showing 12\)/u);
  assert.match(text, /fixtures \(14, showing 12\)/u);
  assert.equal(text.match(/identical-test-body/gu)?.length, 12);
  assert.equal(text.match(/same-fixture-shape/gu)?.length, 12);
  assert.match(text, /--json for all groups and ranges/u);
  assert.match(text, /Read 1 committed file\./u);
  assert.match(text, /Found 21 test groups and 14 fixture groups\./u);
});

test("a preview without a local occurrence keeps its ranges and reports zero matches", async () => {
  const { previewGroup } = await import("../src/reports/test-refactors.mjs");
  const occurrences = [
    { path: "test/first.ts", start: 1, end: 4 },
    { path: "test/second.ts", start: 2, end: 5, sameAs: 1 },
  ];
  const group = { occurrences, reason: "same-fixture-shape" };
  assert.deepEqual(previewGroup(group, "test/unrelated.ts", 1), {
    reason: group.reason,
    occurrences: [occurrences[0]],
    count: 2,
    focusCount: 0,
  });
});
