---
name: quality-refactor
description: Refactor a file flagged by quality-ratchet for size or substantial test duplication. Use for a behavior-preserving split, named table-driven tests, or shared fixture setup.
---

# Refactor a quality finding

For a blocking 1,000-line finding, bring the affected file below 800 physical lines. Look at the whole file for a split by behavior or responsibility. Count any new helpers and destination files so the review shows where the code went.

For a test duplication finding, inspect the cases and their owning suite before choosing a change:

- Use separately named table rows when cases exercise the same action and assertions. Keep the inputs and expected results that explain each scenario visible.
- Extract shared setup when actions or assertions differ. Reuse the nearest domain fixture and create fresh state for each case.
- Keep independent fixtures when they represent different contracts. Check table names, calls, hooks and assertion intent even when the report finds matching shapes.

Hand a substantial finding to one dedicated refactor subagent when available and authorized. Give it the current patch or revision in an isolated checkout, the findings and affected paths, the behavior and tests to preserve, and a narrow edit scope. Keep parent edits out of that scope until it returns. For a small local fixture reuse or when delegation is unavailable, do the same review in a focused pass.

Have the worker return the patch, original-to-new case mapping, before and after line counts, and focused verification. Check that each original scenario still runs independently with its assertions and setup order. Integrate the patch and run the consumer's focused tests and appropriate quality check. Use the owning repository's policy for any exception.

To find candidates on a committed revision, see [local use](../../../docs/local-use.md#test-refactor-candidates).
