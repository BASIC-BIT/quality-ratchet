import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { skillPath } from "../src/refactor-guidance.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import { renderRefactors } from "../src/reports/refactors.mjs";
import { renderSplit, verifySplit } from "../src/reports/verify-split.mjs";
import { parseArgs } from "../src/cli.mjs";
import {
  commit,
  commitBlobs,
  git,
  repeatedBytes,
  toolRoot,
  withRepo,
  write,
} from "./helpers/repo.mjs";

test("the packaged refactor guide gives runnable examples for all three commands", () => {
  const guide = readFileSync(join(toolRoot, skillPath), "utf8");
  const commands = Array.from(
    guide.matchAll(/^node bin\/quality-ratchet\.mjs (.+)$/gmu),
    ([, args]) => parseArgs(args.split(/\s+/u)),
  );
  assert.deepEqual(
    commands.map((entry) => entry.command),
    ["report-refactors", "report-test-refactors", "verify-split"],
  );
  for (const entry of commands) assert.equal(entry.repo, "/path/to/app");
  const split = commands.at(-1);
  assert.equal(split.base, "TRIGGER_SHA");
  assert.equal(split.path, "src/report.ts");
  assert.deepEqual(split.destinations, [
    "src/periods.ts",
    "test/periods.test.ts",
  ]);
});

function runCommand(repo, command, ...args) {
  const result = spawnSync(
    process.execPath,
    [
      join(toolRoot, "bin/quality-ratchet.mjs"),
      command,
      "--repo",
      repo,
      ...args,
    ],
    { encoding: "utf8" },
  );
  assert.ok([0, 1, 2].includes(result.status), result.stderr);
  return result;
}
function runJson(repo, command, ...args) {
  const result = runCommand(repo, command, "--json", ...args);
  return { status: result.status, ...JSON.parse(result.stdout) };
}
function run(repo, ...args) {
  const out = runJson(repo, "report-refactors", ...args);
  assert.ok([0, 2].includes(out.status));
  return out;
}
const firstGroup = (stdout) =>
  JSON.parse(
    stdout.split("\n").find((line) => line.includes('"occurrences":')),
  );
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
    const incomplete = run(repo);
    assert.equal(incomplete.status, 2);
    assert.deepEqual(incomplete.unparsed, [
      { path: "test/ignored.test.ts", check: "complexity" },
    ]);
    assert.deepEqual(incomplete.complexity, report.complexity);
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
    const production = run(repo, "--path", "src/base.ts");
    assert.equal(production.status, 0);
    assert.equal(production.focus, "src/base.ts");
    assert.equal(production.files, 1);
    assert.deepEqual(production.coverage["test-structure"], {
      defaultMode: "ratchet",
      eligibleFilesOutsideFocus: 2,
      eligibleFiles: 0,
      measuredFiles: 0,
    });
    const text = renderRefactors(production);
    assert.match(text, /test-structure measured 0 of 0 eligible files/u);
    assert.match(
      text,
      /outside test-structure scope.*Omit --path to check 2 eligible test sources/u,
    );
    assert.match(text, /Read 1 committed file\./u);
    assert.match(text, /file-size measured 1 of 1 eligible file /u);
    const ineligible = runJson(
      repo,
      "report-test-refactors",
      "--path",
      "src/base.ts",
    );
    assert.equal(ineligible.status, 2);
    assert.match(
      ineligible.error,
      /not eligible committed JS\/TS test source/u,
    );

    const local = run(repo, "--path", path);
    assert.equal(local.status, 0);
    assert.equal(local.coverage["test-structure"].measuredFiles, 2);
    assert.equal(
      Object.hasOwn(
        local.coverage["test-structure"],
        "eligibleFilesOutsideFocus",
      ),
      false,
    );
    assert.match(renderRefactors(local), /Read 2 committed files\./u);
    assert.doesNotMatch(renderRefactors(local), /Omit --path/u);
    assert.equal(local.fixtures[0].occurrences.length, 3);
    assert.equal(local.fixtures[0].dedicated, true);
    assert.equal(local.fixtures[0].files, 1);
    const standalone = runJson(repo, "report-test-refactors", "--path", path);
    assert.equal(standalone.status, 0);
    assert.deepEqual(standalone.fixtures, local.fixtures);
    write(repo, "test/b.test.ts", setup(5));
    commit(repo);
    const cross = run(repo, "--path", "test/b.test.ts");
    assert.equal(cross.fixtures[0].files, 2);
    assert.equal(cross.fixtures[0].occurrences.length, 4);
    const partner = runJson(
      repo,
      "report-test-refactors",
      "--path",
      "test/b.test.ts",
    );
    assert.equal(partner.status, 0);
    assert.deepEqual(partner.fixtures, cross.fixtures);
    assert.doesNotMatch(JSON.stringify(cross), /private-data|users|teams/);
  }));

test("a focused preview locates a match beyond the first page without reordering copy references", () =>
  withRepo((repo) => {
    const path = "test/z.test.ts";
    const earlier = "test/a.test.ts";
    write(repo, earlier, [1, 1, 2, 3, 4, 5].map(setup).join("\n"));
    write(repo, path, ["// setup", setup(1), setup(2)].join("\n"));
    commit(repo);
    for (const command of ["report-refactors", "report-test-refactors"]) {
      const { status, stdout } = runCommand(repo, command, "--path", path);
      assert.equal(status, 0, stdout);
      assert.ok(stdout.includes("Focused on " + JSON.stringify(path)));
      const sample = firstGroup(stdout);
      assert.equal(sample.count, 8);
      assert.equal(sample.focusCount, 2);
      assert.deepEqual(sample.firstInFocus, { path, start: 2, end: 7 });
      assert.ok(sample.occurrences.every((item) => item.path === earlier));
      assert.equal(sample.occurrences[1].sameAs, 1);
      assert.doesNotMatch(stdout, /private-data/u);
    }
  }));

test("dedicated review guidance is specific to the failing gate", async () => {
  const { refactorGuidance, refactorInstructions, isExtreme } =
    await import("../src/refactor-guidance.mjs");
  const hint = (name, row, mode = "ratchet") =>
    refactorGuidance({ name, report: { findings: [{ ...row, mode }] } });
  assert.deepEqual(
    refactorInstructions([{ name: "complexity", report: { findings: [] } }]),
    [],
  );
  assert.equal(hint("file-size", {}), null);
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
    const disabled = { defaultMode: "off", eligibleFiles: 0, measuredFiles: 0 };
    assert.deepEqual(report.coverage, {
      "file-size": {
        defaultMode: "ratchet",
        eligibleFiles: 2,
        measuredFiles: 2,
      },
      complexity: disabled,
      "test-structure": disabled,
    });
    assert.match(renderRefactors(report), /test-structure.*0 of 0.*off/u);
    assert.doesNotMatch(renderRefactors(report), /Omit --path/u);
    const focused = run(repo, "--path", "test/alpha.test.ts");
    assert.equal(focused.status, 0);
    assert.doesNotMatch(
      renderRefactors(focused),
      /Omit --path|outside test-structure scope/u,
    );
    assert.deepEqual(focused.coverage["test-structure"], {
      ...disabled,
      eligibleFilesOutsideFocus: 0,
    });
    const tests = runJson(repo, "report-test-refactors");
    assert.equal(tests.status, 0);
    assert.deepEqual(tests.coverage, { "test-structure": disabled });
    for (const key of ["size", "complexity", "tests", "fixtures"])
      assert.deepEqual(report[key], []);
  }));

test("coverage counts effective overrides even when a check defaults to off", () =>
  withRepo((repo) => {
    write(
      repo,
      "quality-ratchet.json",
      JSON.stringify({
        schemaVersion: 1,
        checks: {
          complexity: { mode: "off", reason: "Only check selected files" },
        },
        overrides: [
          {
            files: ["src/checked.ts"],
            reason: "Selected",
            checks: { complexity: { mode: "ratchet" } },
          },
        ],
      }),
    );
    write(repo, "src/checked.ts", branchy(16));
    commit(repo);
    const report = run(repo);
    assert.equal(report.status, 0, report.error);
    assert.deepEqual(report.coverage.complexity, {
      defaultMode: "off",
      eligibleFiles: 1,
      measuredFiles: 1,
    });
    assert.equal(report.complexity.length, 1);
    const focused = run(repo, "--path", "src/checked.ts");
    assert.equal(focused.status, 0);
    assert.doesNotMatch(renderRefactors(focused), /Omit --path/u);
    assert.match(renderRefactors(focused), /No test sources are eligible/u);
    assert.equal(
      focused.coverage["test-structure"].eligibleFilesOutsideFocus,
      0,
    );
    assert.deepEqual(report.coverage["test-structure"], {
      defaultMode: "ratchet",
      eligibleFiles: 0,
      measuredFiles: 0,
    });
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

const split = (repo, base, ...paths) =>
  runJson(
    repo,
    "verify-split",
    "--base",
    base,
    "--path",
    "src/report.ts",
    ...paths,
  );

test("the original and all declared destinations must finish below 800 even if the growth gate passes", () =>
  withRepo((repo) => {
    write(repo, "src/report.ts", "// private\n".repeat(1000));
    const base = commit(repo);
    write(repo, "src/report.ts", "\n".repeat(999));
    write(repo, "src/window.ts", "\n".repeat(800));
    write(repo, "-case.test.ts", "\n".repeat(799));
    const head = commit(repo);
    const files = [
      "--destination",
      "src/window.ts",
      "--destination=-case.test.ts",
    ];
    write(repo, "src/report.ts", "\n");
    const failed = split(repo, base, ...files);
    assert.equal(failed.status, 1);
    assert.equal(failed.base, base);
    assert.equal(failed.commit, head);
    assert.deepEqual(failed.original, { path: "src/report.ts", lines: 1000 });
    assert.equal(failed.targetBelow, 800);
    assert.equal(failed.destinationsNamed, 2);
    assert.doesNotMatch(renderSplit(failed), /Only the original/u);
    assert.deepEqual(failed.destinations, [
      { path: "src/report.ts", lines: 999, passed: false },
      { path: "src/window.ts", lines: 800, passed: false },
      { path: "-case.test.ts", lines: 799, passed: true },
    ]);
    assert.doesNotMatch(JSON.stringify(failed), /private/u);
    write(repo, "src/window.ts", "\n".repeat(799));
    commit(repo);
    assert.equal(split(repo, base, ...files).status, 0);
  }));

const verify = (repo, base, ...destinations) =>
  verifySplit({ repo, base, path: "src/report.ts", destinations });

test("a removed original needs an explicit, present replacement", () =>
  withRepo((repo) => {
    write(repo, "src/report.ts", "\n".repeat(1001));
    const base = commit(repo);
    const renamed = "src/renamed.ts";
    git(repo, "mv", "src/report.ts", renamed);
    commit(repo);
    assert.throws(() => verify(repo, base), /removed file/u);
    assert.throws(
      () => verifySplit({ repo, base, path: renamed }),
      /committed regular file at the base.*"src\/renamed\.ts"/u,
    );
    assert.equal(verify(repo, base, renamed).passed, false);
    write(repo, renamed, "\n");
    commit(repo);
    const replacement = verify(repo, base, renamed);
    assert.equal(replacement.passed, true);
    assert.equal(replacement.destinationsNamed, 1);
    assert.doesNotMatch(renderSplit(replacement), /Only the original/u);
    for (const [path, error] of [
      ["gone.ts", /committed regular file at HEAD.*"gone\.ts"/u],
      ["old\nname.ts", /HEAD.*"old\\nname\.ts"/u],
      ["../outside.ts", /Invalid Git source path/u],
      ["src/report.ts", /once, excluding the original/u],
      [renamed, /once, excluding the original/u],
    ])
      assert.throws(() => verify(repo, base, renamed, path), error);
  }));

test("the trigger must be an eligible committed file at the standard cap", () =>
  withRepo((repo) => {
    write(repo, "src/report.ts", "\n".repeat(999));
    const small = commit(repo);
    assert.throws(
      () => verify(repo, small),
      /999 physical lines.*1,000-line cap/u,
    );
    write(repo, "src/report.ts", "\n".repeat(1001));
    write(
      repo,
      "quality-ratchet.json",
      JSON.stringify({
        schemaVersion: 1,
        overrides: [
          {
            files: ["src/*.ts"],
            reason: "custom",
            checks: { fileSize: { maxLines: 750 } },
          },
        ],
      }),
    );
    const custom = commit(repo);
    write(repo, "quality-ratchet.json", JSON.stringify({ schemaVersion: 1 }));
    const trigger = commit(repo);
    const unsupported = split(repo, custom);
    assert.equal(unsupported.status, 2);
    assert.match(unsupported.error, /only the standard 1,000-line cap.*750/u);
    assert.equal(verify(repo, trigger).passed, false);
    const usage = runJson(repo, "verify-split", "--path", "src/report.ts");
    assert.equal(usage.status, 2);
    assert.match(usage.error, /--base/u);
    assert.throws(
      () => parseArgs(["report-refactors", "--destination", "src/report.ts"]),
      /Unsupported option/u,
    );
  }));

test("explicit fixtures count toward a split even when excluded from routine checks", () =>
  withRepo((repo) => {
    const path = "test/fixtures/rows.ts";
    write(
      repo,
      "quality-ratchet.json",
      JSON.stringify({
        schemaVersion: 1,
        scope: { exclude: ["test/fixtures/**"] },
      }),
    );
    write(repo, "src/report.ts", "\n".repeat(1000));
    write(repo, path, "\n".repeat(1000));
    const base = commit(repo);
    write(repo, "src/report.ts", "export {};\n");
    write(repo, path, "\n".repeat(800));
    commit(repo);
    assert.throws(
      () => verifySplit({ repo, base, path }),
      /outside the enabled file-size scope/u,
    );
    const originalOnly = split(repo, base);
    assert.equal(originalOnly.status, 0);
    assert.equal(originalOnly.destinationsNamed, 0);
    assert.match(
      renderSplit(originalOnly),
      /Only the original.*--destination/u,
    );
    assert.deepEqual(verify(repo, base, path).destinations.at(-1), {
      path,
      lines: 800,
      passed: false,
    });
    write(repo, path, "\n".repeat(799));
    commit(repo);
    assert.equal(verify(repo, base, path).passed, true);
  }));

test("both renderers distinguish empty and incomplete coverage lists", async () => {
  const { renderTestRefactors } =
    await import("../src/reports/test-refactors.mjs");
  const report = {
    commit: "abc",
    files: 1,
    coverage: {},
    size: [],
    complexity: [],
    tests: [],
    fixtures: [],
  };
  const missing = { path: "test/a.test.ts", check: "test-structure" };
  for (const render of [renderRefactors, renderTestRefactors]) {
    assert.equal(render({ ...report, unparsed: [] }), render(report));
    const text = render({ ...report, unparsed: [missing] });
    assert.match(text, /Cannot parse test source/u);
    assert.ok(text.includes(JSON.stringify(missing)));
    assert.doesNotMatch(text, /undefined/u);
    const size = render({
      ...report,
      unparsed: [{ ...missing, check: "file-size" }],
    });
    assert.match(size, /Cannot measure file size for/u);
    assert.doesNotMatch(size, /Cannot measure complexity/u);
  }
});

test("an incomplete inventory retains measured results without echoing bad source", () =>
  withRepo((repo) => {
    const broken = "test/a.test.ts";
    const focus = "test/b.test.ts";
    write(repo, broken, "const privateValue = ???;\n" + "\n".repeat(999));
    write(repo, focus, setup(1) + "\n" + branchy(15));
    write(repo, "test/c.test.ts", setup(2));
    commit(repo);
    const result = run(repo);
    assert.equal(result.status, 2);
    assert.equal(result.strictExitCode, 2);
    assert.match(result.error, /incomplete/i);
    assert.deepEqual(result.unparsed, [
      { path: broken, check: "test-structure" },
      { path: broken, check: "complexity" },
    ]);
    assert.equal(result.size[0].path, broken);
    assert.equal(result.size[0].lines, 1000);
    assert.equal(result.complexity[0].path, focus);
    assert.equal(result.fixtures[0].files, 2);
    assert.doesNotMatch(JSON.stringify(result), /privateValue|private-data/u);

    const focused = run(repo, "--path", focus);
    assert.equal(focused.status, 2);
    assert.deepEqual(focused.unparsed, [
      { path: broken, check: "test-structure" },
    ]);
    assert.deepEqual(focused.coverage, {
      "file-size": {
        defaultMode: "ratchet",
        eligibleFiles: 1,
        measuredFiles: 1,
      },
      complexity: {
        defaultMode: "ratchet",
        eligibleFiles: 1,
        measuredFiles: 1,
      },
      "test-structure": {
        defaultMode: "ratchet",
        eligibleFiles: 3,
        measuredFiles: 2,
      },
    });
    assert.deepEqual(focused.size, []);
    assert.deepEqual(focused.complexity, result.complexity);
    assert.deepEqual(focused.fixtures, result.fixtures);
    const text = renderRefactors(focused);
    assert.match(text, /incomplete/i);
    assert.ok(text.includes(broken));
    assert.doesNotMatch(text, /privateValue|private-data/u);
    const report = runJson(repo, "report-test-refactors", "--path", focus);
    assert.equal(report.status, 2);
    assert.equal(report.strictExitCode, 2);
    assert.deepEqual(report.unparsed, focused.unparsed);
    assert.deepEqual(report.coverage, {
      "test-structure": focused.coverage["test-structure"],
    });
    assert.deepEqual(
      report.fixtures[0].occurrences,
      focused.fixtures[0].occurrences,
    );
    const plain = runCommand(repo, "report-test-refactors", "--path", focus);
    assert.equal(plain.status, 2);
    assert.ok(plain.stdout.includes(broken));
    assert.match(plain.stdout, /test-structure.*2 of 3/u);
    assert.match(plain.stdout, /same-fixture-shape/u);
    assert.doesNotMatch(
      plain.stdout + JSON.stringify(report),
      /privateValue|private-data/u,
    );
  }));

test("the combined inventory marks three identical test bodies for dedicated review", () =>
  withRepo((repo) => {
    const path = "test/copied.test.ts";
    const cases = ["first", "second", "third"].map((title) =>
      [
        'it("' + title + '", () => {',
        setup(1),
        "const n = read();",
        "expect(n).toBe(1);",
        "});",
      ].join("\n"),
    );
    write(repo, path, cases.join("\n"));
    commit(repo);
    const report = run(repo);
    assert.equal(report.status, 0);
    assert.equal(report.tests.length, 1);
    assert.equal(report.tests[0].reason, "identical-test-body");
    assert.equal(report.tests[0].dedicated, true);
    assert.equal(report.tests[0].occurrences.length, 3);
    const focused = runJson(repo, "report-test-refactors");
    assert.equal(focused.status, 0);
    assert.deepEqual(focused.tests, report.tests);
    assert.deepEqual(focused.fixtures, report.fixtures);
    assert.doesNotMatch(JSON.stringify(report), /private-data/u);
  }));

test("an oversized blob leaves other measurements intact but cannot pass a split", () =>
  withRepo(async (repo) => {
    const focus = "test/a.test.ts";
    const path = "test/b.test.ts";
    const size = 64 * 1024 * 1024 + 1;
    const base = await commitBlobs(repo, {
      [focus]: setup(1) + "\n" + branchy(15),
      [path]: repeatedBytes(size, 32),
      "test/c.test.ts": setup(2) + "\n".repeat(1000),
    });
    assert.equal(existsSync(join(repo, path)), false);
    assert.equal(git(repo, "cat-file", "-s", "HEAD:" + path), String(size));
    const strict = runCommand(repo, "check", "--base", base);
    assert.equal(strict.status, 2);
    assert.match(strict.stderr + strict.stdout, /test\/b\.test\.ts.*64 MiB/u);
    const skipped = { path, check: "test-structure", reason: "oversized-blob" };
    const result = run(repo);
    assert.equal(result.status, 2);
    assert.equal(result.strictExitCode, 2);
    assert.match(result.error, /64 MiB/u);
    assert.deepEqual(result.unparsed, [
      skipped,
      { ...skipped, check: "file-size" },
      { ...skipped, check: "complexity" },
    ]);
    for (const coverage of Object.values(result.coverage)) {
      assert.equal(coverage.measuredFiles, coverage.eligibleFiles - 1);
    }
    assert.equal(result.size[0].path, "test/c.test.ts");
    assert.equal(result.complexity[0].path, focus);
    assert.equal(result.fixtures[0].files, 2);
    const focused = run(repo, "--path", focus);
    assert.equal(focused.status, 2);
    assert.deepEqual(focused.unparsed, [skipped]);
    assert.equal(focused.coverage["file-size"].measuredFiles, 1);
    assert.equal(focused.coverage.complexity.measuredFiles, 1);
    const tests = runJson(repo, "report-test-refactors");
    assert.equal(tests.status, 2);
    assert.deepEqual(tests.unparsed, [skipped]);
    assert.equal(tests.coverage["test-structure"].measuredFiles, 2);
    assert.deepEqual(tests.fixtures, result.fixtures);

    // Reuse the committed large blob. A syntax error sorts before it.
    const broken = "test/0.test.ts";
    await commitBlobs(repo, { [broken]: "const privateValue = ???;" });
    const mixed = run(repo);
    const narrow = runJson(repo, "report-test-refactors");
    for (const report of [mixed, narrow]) {
      assert.equal(report.status, 2);
      assert.equal(report.strictExitCode, 2);
      assert.match(report.error, /Cannot parse test source/u);
      assert.ok(report.error.includes(JSON.stringify(broken)));
      assert.ok(report.error.includes(JSON.stringify(path)), report.error);
      assert.equal(report.error.match(/64 MiB/gu)?.length, 1);
      assert.ok(
        report.error.includes(report.unparsed.length + " missing measurements"),
      );
      assert.doesNotMatch(report.error, /privateValue/u);
    }
    assert.match(mixed.error, /Cannot measure complexity/u);
    assert.doesNotMatch(narrow.error, /complexity/u);
    assert.ok(renderRefactors(mixed).includes(mixed.error));

    await commitBlobs(repo, { [path]: "export {};\n" });
    assert.throws(() => verifySplit({ repo, base, path }), /64 MiB/u);
  }));

test("a failed committed read identifies the source batch and stays fatal", () =>
  withRepo(async (repo) => {
    const { readSources } = await import("../src/reports/review-sources.mjs");
    const path = "test/cases.test.ts";
    const hash = "0".repeat(40);
    assert.throws(
      () => Array.from(readSources(repo, [{ path, hash }])),
      (error) =>
        error.exitCode === 2 &&
        error.message.includes(path) &&
        error.message.includes(hash) &&
        !error.message.includes(repo),
    );
  }));

test("documented text commands show refactor groups and split results without fixture values", () =>
  withRepo((repo) => {
    const path = "src/report.ts",
      destination = "src/periods.ts";
    write(repo, path, "\n".repeat(1000));
    const base = commit(repo);
    write(repo, path, "\n".repeat(799));
    write(repo, destination, "\n".repeat(800));
    write(repo, "test/a.test.ts", setup(1));
    const inputs = [1, 2, 3, 4, 5, 6, 7, 8, 8, 8, 8];
    write(repo, "test/b.test.ts", inputs.map(setup).join("\n"));
    const head = commit(repo);
    for (const command of ["report-test-refactors", "report-refactors"]) {
      const { status, stdout } = runCommand(repo, command);
      assert.equal(status, 0, stdout);
      assert.ok(stdout.includes(head));
      assert.match(stdout, /test-structure.*2 of 2/u);
      assert.match(stdout, /same-fixture-shape/u);
      assert.match(stdout, /test\/b\.test\.ts/u);
      const sample = firstGroup(stdout);
      assert.equal(sample.count, 12);
      assert.equal(sample.occurrences[1].sameAs, 1);
      assert.ok(sample.occurrences.length < sample.count);
      for (const [i, row] of sample.occurrences.entries()) {
        if (row.sameAs) assert.ok(row.sameAs > 0 && row.sameAs <= i);
      }
      assert.doesNotMatch(stdout, /private-data/u);
    }
    const split = runCommand(
      repo,
      "verify-split",
      "--base",
      base,
      "--path",
      path,
      "--destination",
      destination,
    );
    assert.equal(split.status, 1, split.stdout);
    assert.ok(split.stdout.includes(base) && split.stdout.includes(head));
    assert.match(split.stdout, /below 800 physical lines/u);
    assert.match(split.stdout, /src\/report\.ts.*"lines":799,"passed":true/u);
    assert.match(split.stdout, /src\/periods\.ts.*"lines":800,"passed":false/u);
  }));
