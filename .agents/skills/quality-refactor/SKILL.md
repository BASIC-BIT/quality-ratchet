---
name: quality-refactor
description: Refactor oversized JS or TS files, high cyclomatic or cognitive complexity, repeated fixture setup, or tests that vary only by data. Use for quality-ratchet findings and report-refactors reviews.
---

# Refactor a quality finding

Start with the failing check or the inventory of committed code. Read the whole function or suite and the surrounding callers. Identify the responsibility, the behavior others depend on and a focused test that can show a regression.

Run these commands from the root of the installed tool or its source checkout. Replace `/path/to/app` with the consumer repository. Both commands read committed HEAD. Use `--path` to focus on one file and `--json` to include every match.

```sh
node bin/quality-ratchet.mjs report-refactors --repo /path/to/app
node bin/quality-ratchet.mjs report-test-refactors --repo /path/to/app
```

Check the coverage counts before interpreting empty results. A check with zero eligible files measured nothing. Inspect the scope, mode and overrides if you expected it to run. If either report exits 2, review any `unparsed` paths and checks. Use the available findings to start work. Resolve missing coverage before reporting that the repository is clear.

## Choose the work

- **File size.** For a 1,000-line finding, bring the original and each new module below 800 physical lines. Split by responsibility. Count all destinations, including fixtures and helpers. Keep other consumer limits intact.
- **Complexity.** Bring both scores within the effective limits for every affected function. Start with decisions that change outcomes, side effects or error handling. A small file can hide a large decision tree. Separate policy from execution where that makes the order easier to see.
- **Repeated setup.** Check the operation, field meanings, hook order and fixture lifetime. Reuse the nearest domain fixture and create fresh state per case. Keep differences relevant to the behavior visible. Test actions, sequential state transitions and expected results can look like fixture data.
- **Repeated scenarios.** When test bodies match exactly, check whether their titles promise different behavior and a missing input or assertion hides that difference. For true variants with the same actions and assertions, use separately named rows with explicit inputs and expected outcomes. Keep distinct contracts independent and preserve names, failure isolation and assertion intent. Compare the test runner’s collected names before and after. If a table formatter shortens, quotes or merges labels, use a loop that registers each full name.

## Delegate substantial work

Use one dedicated refactor agent per independent responsibility when available and authorized. The report marks oversized files, over-limit functions scoring above 50 on either measure, and groups with three or more occurrences as `dedicated`. Treat those markers as prompts for review. A two-case table or small helper can stay local. If delegation is unavailable, perform the same focused pass.

Give the worker an isolated revision or the current patch, exact ownership, the findings and limits, public entry points, order-sensitive invariants and focused verification commands. Keep parent edits outside the assignment. Run parallel work on disjoint paths. Integrate shared helpers with a single owner.

## Verify the result

Require the patch, original-to-new case mapping, before and after measurements for every destination and focused test results. Review the actual diff for behavior drift, stale string references, lost assertions, shared mutable state, copied blocks and complexity moved into new helpers. Avoid line packing, arbitrary numbered files and threshold exceptions.

For a committed 1,000-line finding, save the triggering commit ID. After committing the refactor, run `verify-split` with `--base` set to that ID, `--path` set to the original path and one `--destination` for each additional file that received code. Include fixture files even when the routine scan excludes them. Check the diff for omitted paths. The command includes the original automatically if it still exists and fails at 800 lines. For an uncommitted finding, measure each destination directly.

Replace `TRIGGER_SHA` and the example paths with the recorded commit and actual paths.

```sh
node bin/quality-ratchet.mjs verify-split --repo /path/to/app --base TRIGGER_SHA --path src/report.ts --destination src/periods.ts --destination test/periods.test.ts
```

See `docs/local-use.md` in the source checkout at the same revision for policy options and additional examples.

Run focused tests and the consumer's normal quality check against the intended base. Rerun the inventory on the committed revision to catch inherited debt the growth check allows. Keep structural matches advisory. Document why any intentionally separate cases should stay that way.
