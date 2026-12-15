import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveComparison, loadPolicySelection } from "./git/comparison.mjs";
import { SetupError } from "./git/commands.mjs";
import { ConfigurationError } from "./config/validate.mjs";
import { runQuality, runScanner, diagnosticRecord } from "./runner.mjs";
import { coverageFor, scanContext } from "./report.mjs";
import { collectTestSourceInventory } from "./reports/test-size.mjs";
import { summarizeTestDebt } from "./reports/test-debt.mjs";
import { refactorGuidance } from "./refactor-guidance.mjs";
import { toolManifest } from "./tool-manifest.mjs";
import { supportsNodeVersion } from "./runtime.mjs";
const toolRoot = dirname(dirname(fileURLToPath(import.meta.url)));
function valueOption(command, flag) {
  if (flag === "--repo") return true;
  if (command === "verify-split") return flag === "--base" || flag === "--path";
  if (flag === "--path")
    return ["report-test-refactors", "report-refactors"].includes(command);
  return flag === "--base" && ["check", "explain-config"].includes(command);
}
function readValue(args, inline) {
  const value = inline ?? args.shift();
  if (
    !value ||
    (inline === undefined && value.startsWith("-")) ||
    value.includes("\0")
  )
    throw new SetupError("Option requires a value");
  return value;
}
export function parseArgs(argv) {
  const args = [...argv],
    command = args[0] && !args[0].startsWith("-") ? args.shift() : "check";
  if (
    ![
      "check",
      "report-test-debt",
      "report-test-size",
      "report-test-refactors",
      "report-refactors",
      "verify-split",
      "explain-config",
    ].includes(command)
  )
    throw new SetupError("Unsupported command");
  const options = { command, repo: process.cwd(), json: false };
  const seen = new Set();
  while (args.length) {
    const arg = args.shift();
    const assignment = /^(--path|--destination)=(.*)$/su.exec(arg);
    const flag = assignment?.[1] ?? arg;
    const inline = assignment?.[2];
    if (flag === "--destination" && command === "verify-split") {
      (options.destinations ??= []).push(readValue(args, inline));
      continue;
    }
    if (seen.has(flag)) throw new SetupError("Duplicate option");
    seen.add(flag);
    if (flag === "--json") {
      options.json = true;
      continue;
    }
    if (!valueOption(command, flag)) throw new SetupError("Unsupported option");
    options[flag.slice(2)] = readValue(args, inline);
  }
  return options;
}
function renderScanners(report) {
  const lines = [
    `Enabled files: ${report.coverage.enabledFiles}; blocking coverage: ${report.coverage.blockingFiles}`,
  ];
  if (report.coverage.error) lines.push(report.coverage.error);
  for (const scan of report.scanners) {
    lines.push(
      `${scan.name}: ${scan.state}${scan.error ? ` (${scan.error})` : ""}`,
    );
    const guidance = refactorGuidance(scan);
    if (guidance) lines.push(guidance);
    lines.push(
      ...(scan.report?.findings ?? [])
        .slice(0, 30)
        .map((row) => JSON.stringify(row)),
    );
    if (scan.report?.findings.length > 30)
      lines.push("Additional findings are available with --json.");
  }
  return lines;
}
function renderView(name, view) {
  const lines = [
    `${name}: ${view.state} (informational; ${view.coverage.inventory})`,
  ];
  if (view.error) lines.push(view.error);
  if (!view.data) return lines;
  const source = view.data.source ?? view.data;
  lines.push(
    `Test source: ${source.files} files / ${source.lines} lines; ${source.oversizedFiles.length} oversized files at ${source.oversizedLines} lines.`,
    ...source.oversizedFiles.slice(0, 15).map((row) => JSON.stringify(row)),
  );
  if (view.data.hotspots)
    lines.push(
      `Exact pairs: ${view.data.exactClonePairs}; test-involved: ${view.data.testInvolvedPairs}`,
      ...view.data.hotspots.map((row) => JSON.stringify(row)),
      view.data.caveat,
    );
  return lines;
}
function render(report) {
  const lines = [
    `Active policy: ${report.policy.active.hash} from ${report.policy.configCommit}`,
    "Omitted settings use resolved tool defaults. Proposed settings do not enforce this comparison.",
  ];
  if (report.policy.changed)
    lines.push(
      "Proposed policy changes:",
      ...report.policy.diff.map((row) => JSON.stringify(row)),
    );
  if (report.scanners) lines.push(...renderScanners(report));
  const views =
    report.advisories ??
    (report.report ? { [report.command]: report.report } : {});
  for (const [name, view] of Object.entries(views))
    lines.push(...renderView(name, view));
  if (!report.scanners && !report.report)
    lines.push(
      JSON.stringify(report.policy.active, null, 2),
      JSON.stringify(report.coverage),
    );
  return lines.join("\n");
}
function diagnostic(command, context) {
  const name = command === "report-test-size" ? "testSize" : "testDebt";
  const enabled =
    name === "testSize"
      ? context.selection.active.reports.testSize.enabled
      : context.selection.active.reports.testDebt;
  if (!enabled) return diagnosticRecord(name, context);
  try {
    const inventory = collectTestSourceInventory(scanContext(context));
    if (name === "testSize")
      return diagnosticRecord(name, context, inventory.testSize);
    const duplication = runScanner("duplication", context);
    if (duplication.state !== "scanned")
      throw new Error("Diagnostic scan failed");
    return diagnosticRecord(
      name,
      context,
      summarizeTestDebt(duplication.report.currentClones, inventory.testDebt),
    );
  } catch {
    return diagnosticRecord(
      name,
      context,
      null,
      "Enabled diagnostic report failed",
    );
  }
}
function inspectTool(argv) {
  if (argv.length === 1 && argv[0] === "--version") {
    console.log(toolManifest(toolRoot).version);
    return true;
  }
  if (argv[0] === "tool-manifest") {
    if (argv.length > 2 || (argv[1] && argv[1] !== "--json"))
      throw new SetupError("Unsupported manifest option");
    console.log(JSON.stringify(toolManifest(toolRoot), null, 2));
    return true;
  }
  return false;
}
function printReport(options, report, renderText = render) {
  console.log(
    options.json ? JSON.stringify(report, null, 2) : renderText(report),
  );
}
async function runCommand(options) {
  if (options.command === "verify-split") {
    const { verifySplit, renderSplit } =
      await import("./reports/verify-split.mjs");
    const report = verifySplit(options);
    printReport(options, report, renderSplit);
    return report.passed ? 0 : 1;
  }
  if (options.command === "report-refactors") {
    const { reportRefactors, renderRefactors } =
      await import("./reports/refactors.mjs");
    const report = await reportRefactors(resolve(options.repo), options.path);
    printReport(options, report, renderRefactors);
    return report.strictExitCode ?? 0;
  }
  if (options.command === "report-test-refactors") {
    const { reportTestRefactors, renderTestRefactors } =
      await import("./reports/test-refactors.mjs");
    const report = reportTestRefactors(resolve(options.repo), options.path);
    printReport(options, report, renderTestRefactors);
    return 0;
  }
  const comparison = resolveComparison({
    repo: resolve(options.repo),
    base: options.command.startsWith("report-") ? "HEAD" : options.base,
  });
  const context = {
    comparison,
    selection: loadPolicySelection(comparison),
    toolRoot,
  };
  let report, code;
  if (options.command === "check") {
    report = await runQuality(context);
    code = report.strictExitCode;
  } else if (options.command === "explain-config") {
    report = { policy: context.selection, coverage: coverageFor(context) };
    code = 0;
  } else {
    const view = diagnostic(options.command, context);
    report = {
      command: options.command,
      policy: context.selection,
      report: view,
    };
    code = view.state === "error" ? 2 : 0;
  }
  printReport(options, report);
  return code;
}
export async function main(argv = process.argv.slice(2)) {
  const json = argv.includes("--json");
  try {
    if (!supportsNodeVersion(process.versions.node))
      throw new SetupError("Unsupported tool runtime; use Node >=24.22.1 <25");
    if (inspectTool(argv)) return 0;
    return await runCommand(parseArgs(argv));
  } catch (error) {
    const message =
      error instanceof SetupError || error instanceof ConfigurationError
        ? error.message
        : "Quality operation failed";
    console.log(
      json
        ? JSON.stringify({
            schemaVersion: 1,
            error: message,
            strictExitCode: 2,
          })
        : message,
    );
    return 2;
  }
}
