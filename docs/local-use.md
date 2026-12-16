# Local use

Install the tool in its own checkout pinned to the reviewed release commit. Use Node 24.22.1 or a later Node 24 release and `npm ci --ignore-scripts`. Version 1.1.1 requires Git 2.11 or newer for `git diff --output`. Application dependencies are unnecessary. Keep the tool outside authored application source, or in the hard-excluded `.quality-ratchet-tool` directory.

Version 1.1.0 keeps Node 24.22.1 as the action runtime and minimum supported runtime. The setup below pins published release commit `a0dfcca184fd83f0a23762f29353c7772c17906f`. Version 1.1.0 is a [published release](https://github.com/BASIC-BIT/quality-ratchet/releases/tag/v1.1.0); verify that its tag resolves to that commit before adopting it. Running an older pinned tool locally on newer Node does not update its hosted action pin.

## Commands

```sh
node /path/to/quality-ratchet/bin/quality-ratchet.mjs check --repo /path/to/app --base origin/main
node /path/to/quality-ratchet/bin/quality-ratchet.mjs explain-config --repo /path/to/app --base origin/main --json
node /path/to/quality-ratchet/bin/quality-ratchet.mjs report-test-size --repo /path/to/app --json
node /path/to/quality-ratchet/bin/quality-ratchet.mjs report-test-debt --repo /path/to/app --json
node /path/to/quality-ratchet/bin/quality-ratchet.mjs tool-manifest --json
```

In PowerShell, quote paths with spaces:

```powershell
node 'C:/tools/quality-ratchet/bin/quality-ratchet.mjs' check --repo 'D:/work/my app' --base origin/main --json
```

`check` is the default command. An omitted base resolves from the remote default branch when available. No command fetches automatically. Choose a fetched ref explicitly when that default is unavailable. Strict checks include eligible working-tree and untracked files. Their source identity is rechecked so intervening edits fail instead of producing a stale verdict.

Absolute diagnostics use committed HEAD policy and display pending configuration without applying it. They do not require a remote default branch. The tool manifest records runtime, dependency versions, lock hash and trusted asset hash. It describes installed identity, not completed hosted release qualification.

| Exit | Meaning                                                                  |
| ---- | ------------------------------------------------------------------------ |
| 0    | No blocking configured regressions, including advisory-only findings     |
| 1    | Blocking regressions                                                     |
| 2    | Setup, policy, parser, scanner, malformed report or stale-source failure |

The local strict command does not accept PR labels. The hosted adapter applies exception policy after preserving strict findings in its JSON evidence.

## Git EOL conversion

For selected local paths, fixed read-only Git metadata operations establish effective text/eol attributes, autocrlf and index provenance. One byte canonicalizer removes CR only before LF where Git conversion applies. Local comparison hashing and in-memory duplication identity share that projection. Raw scanner input, caller source/index/config and immutable hosted blobs stay exact. Authored EOL-only literal edits that Git preserves still have hunks and can block. See [release limits](releases.md#behavior-and-limits) for the unchanged split-literal tokenizer limitation.

## Tool development

```sh
npm ci --ignore-scripts
npm run check
node scripts/package-smoke.mjs
node bin/quality-ratchet.mjs check --base origin/main --json
```

The check script runs test, lint, format and schema/example validation. Test discovery enumerates only actual `*.test.mjs` under `test`, excluding fixture/helper trees. The smoke script installs only locked production dependencies in temporary storage, verifies native/parser availability, checks clean and duplicate source, and verifies saved operational-failure evidence. Development tests never run inside a consuming action.

## Installation and diagnostic details

The following setup pins published and qualified v1.1.0 release commit `a0dfcca184fd83f0a23762f29353c7772c17906f`. [Release check 41897737237](https://github.com/BASIC-BIT/quality-ratchet/actions/runs/41897737237) passed for this exact source. See the [release record](releases.md#candidate-identity-and-publication) and [acceptance record](acceptance.md) for qualification evidence, then complete the consumer checks in [adoption](adoption.md). Keep optional dependencies enabled for jscpd's platform executable:

```text
git clone https://github.com/BASIC-BIT/quality-ratchet.git ../quality-ratchet-tool
git -C ../quality-ratchet-tool checkout --detach a0dfcca184fd83f0a23762f29353c7772c17906f # v1.1.0
npm --prefix ../quality-ratchet-tool ci --ignore-scripts --include=optional
```

An omitted strict-check base uses the local `origin/HEAD` symbolic reference. Missing history or an unavailable default requires an explicit base and otherwise exits 2. Repeated or unsupported flags also exit 2. The tool does not change Git configuration.

Forced-text comparison patches use tool-owned temporary disk proportional to changed content, including binary assets. Keep enough temporary space for the patch; source scanning remains bounded independently.

Enabled report failures, missing or contradictory scanner output, signals, timeouts and output overflow are operational errors. Child scanners have a 180-second ceiling and a 64 MiB output limit. Text output bounds finding and hotspot lists; JSON retains complete findings and inventory.

Test-size inventory uses JS/TS test/support files within global and file-size scopes, even when the file-size gate is off. Test-debt inventory uses duplication scope and reuses its current scan. These denominators can differ. Tests, stories, E2E support and fixture modules count when eligible. An unchanged oversized test may warn while the strict delta passes; a newly enlarged offender still fails.

Test-debt reports pair categories and up to 15 hotspots ordered by participating lines, occurrences and path. Clone ranges can overlap, so participating lines are not an estimate of removable lines. A successful absolute report does not establish a clean strict comparison.

## Refactor inventory

Run this command from a reviewed tool checkout that includes `report-refactors`. It reads committed HEAD, including its policy, and skips generated files and disabled checks. It ignores working changes and does not load the consumer's executable configuration.

```sh
node bin/quality-ratchet.mjs report-refactors --repo /path/to/app
node bin/quality-ratchet.mjs report-refactors --repo /path/to/app --path src/checkout.ts --json
```

The inventory includes existing debt even when a pull request has no blocking regression. It reports sizes at or above each effective cap, functions over either complexity limit, and structural test candidates. A path limits size and complexity to that file. Both refactor reports accept `--path=-case.test.ts` when the first character of a path is a dash. A test focus still reads eligible test partners throughout the repo and returns groups touching the path. `files` counts all selected source files, including those above the read limit. Text output shows up to 12 rows per category and five ranges per group. JSON includes every range and omits source, function names and literal values.

Both reports include `coverage` for each check they request. Compare `measuredFiles` with `eligibleFiles` before interpreting an empty list. A count of 0 of 0 means the check covered no files. `defaultMode` shows the repository setting before overrides. A check that defaults to `off` can still measure files enabled by an override. The counts include the effective policy and any path focus.

With a test focus, `test-structure` includes eligible partners. The combined report considers only the focused path for size and complexity.

For a path outside test comparison scope, `report-test-refactors` rejects the focus. The combined command, such as `report-refactors --path src/checkout.ts`, shows 0 of 0 for test structure. JSON records the selected path in `focus` and adds `eligibleFilesOutsideFocus` to `coverage["test-structure"]` in this case. It counts eligible test and support files in the committed tree without reading their contents. A positive number means omitting `--path` will include those files. Zero means the full scan has no eligible test sources either, including when duplication is off.

Use the [quality-refactor skill](../.agents/skills/quality-refactor/SKILL.md) for findings marked `dedicated`. That includes oversized files, over-limit functions above 50 on either measure, and groups with three or more occurrences. The standard 1,000-line cap carries a `targetBelow` of 800. For custom caps use the consumer's guidance. A three-occurrence fixture group can be local to one file. Cross-file pairs remain visible for review.

Both reports exit 0 for a complete inventory and 2 on failure. A source syntax error or a committed source larger than the 64 MiB read limit leaves the other results available. Oversized sources appear with `reason` set to `oversized-blob`. They count as eligible and unmeasured for each affected check. `verify-split` requires every requested line count and stops with exit 2 on an oversized source. Each affected check and repository-relative path appears in `unparsed`. Text output shows the first 12. A test focus can report an unparsed fixture partner outside the requested path. Resolve the listed failures before treating empty categories as clean. A failed Git read stops any of the three commands with exit 2. For a failed blob batch, the error identifies the starting path and object ID. The failing file may be later in that batch.

These are review recommendations. The strict Git comparison and its exception policy remain unchanged. The hosted summary and local check point to the skill on relevant regressions without running a second repository scan.

## Verify a file split

When a committed file reaches the standard 1,000-line limit, keep its commit ID. After committing the refactor, run the following from the tool checkout. Name every additional destination, including fixtures or existing helpers that received code.

```sh
node bin/quality-ratchet.mjs verify-split --repo /path/to/app \
  --base TRIGGER_SHA --path src/reports.ts \
  --destination src/reports/periods.ts --destination test/periods.test.ts --json
```

Replace `TRIGGER_SHA` with the saved commit ID. The command reads that exact commit and committed HEAD. It uses the triggering commit's file-size policy. A new file that grew too large in an intermediate commit can use that commit as the trigger. For work that never reached a commit, record the measured sizes during review.

The trigger must be in scope for the file-size check. Explicitly named destinations count even if the routine scan excludes them, such as a shared fixture. Each path must point to a committed regular file. An error names the affected path and whether the check failed on the base revision or HEAD. The original path counts automatically when it still exists. A removed original requires a named replacement. The command checks only those paths, so review the diff for missing destinations. Use repository-relative paths and `--destination=-file.ts` for names starting with a dash.

For an in-place refactor, omit `--destination`. The text report then says that only the original was checked. In JSON, `destinationsNamed` counts explicit paths. A value of 0 means the command checked only the original. An original that still exists appears in `destinations` and never contributes to `destinationsNamed`.

Exit 0 means each checked file has fewer than 800 physical lines. Exit 1 means at least one is still too large. Exit 2 means the verification could not run, for example because the original did not meet the 1,000-line trigger or a destination is missing. For a custom cap, the command reports the configured cap and exits 2. Follow the consumer's own guidance. Run the normal quality check as well to cover stricter limits and other checks.

## Test refactor candidates

Run the on-demand report from a tool revision that includes this command:

```sh
node /path/to/quality-ratchet/bin/quality-ratchet.mjs report-test-refactors --repo /path/to/app
node /path/to/quality-ratchet/bin/quality-ratchet.mjs report-test-refactors --repo /path/to/app --path test/example.test.ts --json
```

The report reads committed `HEAD` and its quality policy. It analyzes eligible JS/TS test and support paths in duplication scope. `--path` takes a repository-relative path with forward slashes. It filters reported groups while checking fixture partners across the full eligible corpus. JSON includes the analyzed commit, counts, file ranges and any within-group references. Test titles, fixture values and source snippets stay out of the report.

Both reports use the same rules. They compare direct `it` and `test` bodies within a suite, starting at two cases. Fixture groups include object literals passed at matching call sites or assigned to matching variable names. Two occurrences in different files qualify. In a single file, three occurrences qualify. Groups of three or more carry `dedicated: true`.

The comparison normalizes values by literal type and preserves keys, names and operators. It distinguishes matching test bodies (`identical-test-body`) from variants with different literals (`same-test-body-shape`). Test titles are outside the body. The comparison ignores whitespace and comments between tokens, but quote style and optional semicolons can change the result. Fixture matches use the same distinction. Within a group containing both copies and variants, an occurrence with `sameAs: 1` matches the first occurrence in that group, including its literal tokens. Positions start at one. With `--path`, the text preview names the requested file and shows each group's `focusCount` and `firstInFocus` range, even when its other matches fill the preview. The test report previews up to 12 test groups and 12 fixture groups separately, with six ranges per group. Occurrences stay in order, so a visible `sameAs` always points to an earlier visible row. Use `--json` for the complete list.

The reports omit short blocks, existing tables and cases with added or rearranged statements. A result calls for inspecting the behavior and deciding whether a table or fixture helper fits.

This report is informational and runs only when requested. It uses the same [coverage counts and exit codes](#refactor-inventory) as the combined report. A syntax error in a test or partner file leaves partial results with exit 2. For a blocking finding from the default 1,000-line check, use the [quality-refactor skill](../.agents/skills/quality-refactor/SKILL.md) to target fewer than 800 physical lines. The tool manifest includes the skill and its command examples. In a consumer repo, link to the skill in `BASIC-BIT/quality-ratchet` at the same commit you use for the action.
