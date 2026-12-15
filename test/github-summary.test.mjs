import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { renderSummary } from "../src/github/summary.mjs";
import { skillLocation } from "../src/refactor-guidance.mjs";

const skill = ".agents/skills/quality-refactor/SKILL.md";

test("the published refactor guide has the same contents as the checked-in skill", () => {
  // Record the published commit and its Git blob together. Shallow CI checkouts
  // need no network access or extra history to check the working copy.
  const revision = "e51840ee7a5eea6c945069bbc2fcd893cd245b4a";
  const expectedBlob = "e53878d44d52e7274ea4fec8a988f1b36726bd62";
  assert.ok(
    skillLocation.endsWith(
      `https://github.com/BASIC-BIT/quality-ratchet/blob/${revision}/${skill}`,
    ),
  );
  const source = readFileSync(
    new URL("../" + skill, import.meta.url),
    "utf8",
  ).replaceAll("\r\n", "\n");
  const blob = createHash("sha1")
    .update(`blob ${Buffer.byteLength(source)}\0`)
    .update(source)
    .digest("hex");
  assert.equal(
    blob,
    expectedBlob,
    "Publish the edited skill and update the permalink and blob ID together",
  );
});

test("failure summary makes missing evidence explicit and escapes exactly once", () => {
  const text = renderSummary({
    report: null,
    scanned: null,
    current: null,
    result: {
      exitCode: 2,
      outcome: "error",
      message: "<img>& *text*",
      rationale: null,
    },
  });
  assert.ok(text.includes("&lt;img&gt;&amp; *text*"));
  assert.ok(!text.includes("&amp;lt;"));
  assert.match(text, /missing/i);
  assert.ok(!text.includes("<img>"));
});

import { withRepo } from "./helpers/repo.mjs";
import { runContext, regressionSources } from "./helpers/process.mjs";
import { runQuality } from "../src/runner.mjs";
test("summary shows metrics and duplicate partners without source snippets", async () =>
  withRepo(async (repo) => {
    regressionSources(repo);
    const report = await runQuality(runContext(repo));
    const text = renderSummary({
      report,
      scanned: null,
      current: null,
      result: {
        outcome: "exception",
        message: "Accepted",
        rationale: "<script> *literal* &",
      },
    });
    assert.match(text, /test\/one.ts/);
    assert.match(text, /test\/two.ts/);
    assert.match(text, /cyclomatic/);
    assert.match(text, /tokens/);
    assert.equal(text.split(skill).length - 1, 1);
    assert.ok(text.includes(skillLocation));
    assert.ok(
      text.includes("node bin/quality-ratchet.mjs report-refactors --repo"),
    );
    assert.ok(!text.includes("export function"));
    assert.ok(!text.includes("<script>"));
    assert.ok(text.includes("&lt;script&gt; *literal* &amp;"));
    const bounded = renderSummary({
      report,
      scanned: null,
      current: null,
      result: {
        outcome: "exception",
        message: "Accepted",
        rationale: "a".repeat(100_000),
      },
    });
    assert.ok(bounded.length < 70_000);
    assert.match(bounded, /truncated/);
  }));
