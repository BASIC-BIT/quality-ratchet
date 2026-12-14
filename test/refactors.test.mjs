import { spawnSync } from "node:child_process";
import { join } from "node:path";
import assert from "node:assert/strict";
import test from "node:test";
import { commit, toolRoot, withRepo, write } from "./helpers/repo.mjs";

function run(repo, ...args) {
  const result = spawnSync(
    process.execPath,
    [
      join(toolRoot, "bin/quality-ratchet.mjs"),
      "report-refactors",
      "--repo",
      repo,
      "--json",
      ...args,
    ],
    { encoding: "utf8" },
  );
  assert.ok([0, 2].includes(result.status), result.stderr);
  return { status: result.status, ...JSON.parse(result.stdout) };
}
const branchy = (count) =>
  "function check(input) {\n" +
  "  if (input) return false;\n".repeat(count) +
  "  return true;\n}\n";

test("committed inventory finds old debt, including extreme functions below the file cap", () =>
  withRepo((repo) => {
    write(repo, "large.ts", "\n".repeat(1000));
    write(repo, "edge.ts", branchy(14));
    write(repo, "small.ts", branchy(15));
    write(repo, "high.ts", branchy(50));
    write(repo, "generated/skip.ts", branchy(80));
    const sha = commit(repo);
    write(repo, "small.ts", "broken = ???");
    const report = run(repo);
    assert.equal(report.status, 0);
    assert.equal(report.commit, sha);
    assert.equal(report.files, 5);
    assert.deepEqual(
      report.size.map((x) => [x.path, x.lines, x.targetBelow]),
      [["large.ts", 1000, 800]],
    );
    assert.deepEqual(
      report.complexity.map((x) => [
        x.path,
        x.start,
        x.cyclomatic,
        x.dedicated,
      ]),
      [
        ["high.ts", 1, 51, true],
        ["small.ts", 1, 16, false],
      ],
    );
    assert.equal(run(repo, "--path", "generated/skip.ts").status, 2);
    assert.equal(run(repo, "--path", "../outside.ts").status, 2);
    assert.equal(run(repo, "--base", "HEAD").status, 2);
  }));

test("only selected checks run, using effective thresholds for the focus file", () =>
  withRepo((repo) => {
    write(
      repo,
      "quality-ratchet.json",
      JSON.stringify({
        schemaVersion: 1,
        checks: { duplication: { mode: "off", reason: "No clone report" } },
        overrides: [
          {
            files: ["src/*.ts"],
            reason: "Short files",
            checks: {
              fileSize: { maxLines: 8 },
              complexity: {
                cyclomatic: 5,
                cognitive: 4,
                mode: "advisory",
                reason: "Report only",
              },
            },
          },
        ],
      }),
    );
    write(repo, "src/short.ts", branchy(5));
    write(repo, "test/ignored.test.ts", "bad = ???");
    commit(repo);
    const report = run(repo, "--path", "src/short.ts");
    assert.equal(report.status, 0, report.error);
    assert.equal(report.size[0].maxLines, 8);
    assert.equal(report.size[0].targetBelow, undefined);
    assert.equal(report.complexity[0].mode, "advisory");
    assert.deepEqual(report.complexity[0].thresholds, {
      cyclomatic: 5,
      cognitive: 4,
    });
    assert.deepEqual(report.fixtures, []);
    assert.equal(run(repo).status, 2);
  }));

const setup = (id) =>
  'seed("users", {\n  id: ' +
  id +
  ',\n  name: "private-data",\n  enabled: false,\n  roles: [],\n});';
test("focused structural review preserves cross-file partners and reports substantial within-file setup", () =>
  withRepo((repo) => {
    const path = "test/a.test.ts";
    write(repo, path, [setup(1), setup(2), setup(3)].join("\n"));
    write(repo, "test/b.test.ts", setup(4).replace("users", "teams"));
    commit(repo);
    const local = run(repo, "--path", path);
    assert.equal(local.status, 0);
    assert.equal(local.fixtures[0].occurrences.length, 3);
    assert.equal(local.fixtures[0].dedicated, true);
    assert.equal(local.fixtures[0].files, 1);
    write(repo, "test/b.test.ts", setup(5));
    commit(repo);
    const cross = run(repo, "--path", "test/b.test.ts");
    assert.equal(cross.fixtures[0].files, 2);
    assert.equal(cross.fixtures[0].occurrences.length, 4);
    assert.doesNotMatch(JSON.stringify(cross), /private-data|users|teams/);
  }));

test("dedicated review guidance is specific to the failing gate", async () => {
  const { refactorGuidance, isExtreme } =
    await import("../src/refactor-guidance.mjs");
  const hint = (name, row, mode = "ratchet") =>
    refactorGuidance({ name, report: { findings: [{ ...row, mode }] } });
  assert.equal(isExtreme({ cyclomatic: 50, cognitive: 15 }), false);
  assert.match(
    hint("complexity", { cyclomatic: 12, cognitive: 51 }),
    /dedicated/,
  );
  assert.match(
    hint("complexity", { cyclomatic: 16, cognitive: 15 }),
    /both complexity scores/,
  );
  assert.equal(
    hint("complexity", { cyclomatic: 80, cognitive: 15 }, "advisory"),
    null,
  );
  assert.match(
    hint("duplication", { a: "src/one.js", b: "test/two.test.ts" }),
    /report-refactors/,
  );
  assert.equal(hint("duplication", { a: "src/one.js", b: "src/two.ts" }), null);
});

test("disabled gates skip parsing and do not create review work", () =>
  withRepo((repo) => {
    write(
      repo,
      "quality-ratchet.json",
      JSON.stringify({
        schemaVersion: 1,
        checks: {
          complexity: { mode: "off", reason: "Size only" },
          duplication: { mode: "off", reason: "Size only" },
        },
      }),
    );
    write(repo, "test/alpha.test.ts", "bad = ???\n" + setup(1).repeat(4));
    const sha = commit(repo);
    const report = run(repo);
    assert.equal(report.status, 0, report.error);
    assert.equal(report.commit, sha);
    assert.equal(report.files, 2);
    for (const key of ["size", "complexity", "tests", "fixtures"])
      assert.deepEqual(report[key], []);
  }));

test("focus accepts a leading dash through --path= without weakening flag checks", () =>
  withRepo((repo) => {
    const path = "--draft.test.ts";
    write(repo, path, branchy(15));
    commit(repo);
    const result = run(repo, "--path=" + path);
    assert.equal(result.status, 0, result.error);
    assert.equal(result.focus, path);
    assert.equal(result.complexity[0].path, path);
    assert.equal(
      run(repo, "--path=" + path, "--path", "src/base.ts").status,
      2,
    );
    assert.equal(run(repo, "--path=").status, 2);
    assert.equal(run(repo, "--path", "--json").status, 2);
  }));
