#!/usr/bin/env node

const fs = require("node:fs");
const path = require("node:path");
const {
  analyzeContext,
  cleanContext,
  formatReport,
  loadContextFromFiles,
  optimizeContext,
} = require("../src/index");

function parseArgs(argv) {
  const args = {
    files: [],
    task: "",
    json: false,
    cleaned: false,
    packet: false,
    budget: 0,
    budgetChars: 0,
    profile: "default",
    format: "text",
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--task") {
      args.task = argv[++i] || "";
    } else if (arg === "--json") {
      args.json = true;
    } else if (arg === "--cleaned") {
      args.cleaned = true;
    } else if (arg === "--packet") {
      args.packet = true;
    } else if (arg === "--budget") {
      args.budget = Number(argv[++i] || 0);
    } else if (arg === "--budget-chars") {
      args.budgetChars = Number(argv[++i] || 0);
    } else if (arg === "--profile") {
      args.profile = argv[++i] || "default";
    } else if (arg === "--format") {
      args.format = argv[++i] || "text";
    } else if (arg === "--help" || arg === "-h") {
      args.help = true;
    } else {
      args.files.push(arg);
    }
  }

  return args;
}

function usage() {
  return [
    "ctxlint <context.json|file...> [--task \"current task\"] [--json] [--cleaned] [--packet --budget 4000]",
    "",
    "Input can be:",
    "  - JSON with system/messages/tools/documents/memory/currentTask",
    "  - one or more plain text files, treated as context documents",
    "  - stdin when no file is passed",
    "",
    "Examples:",
    "  ctxlint trace.json --task \"fix auth timeout\"",
    "  ctxlint AGENTS.md docs/*.md --task \"add billing export\" --json",
    "  ctxlint trace.json --task \"fix auth timeout\" --packet --budget 600 --profile openai",
    "  ctxlint trace.json --task \"fix auth timeout\" --packet --budget-chars 500 --format messages",
    "  cat prompt.txt | ctxlint --task \"write migration\"",
  ].join("\n");
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write(`${usage()}\n`);
    return;
  }

  let context;
  if (args.files.length > 0) {
    const absoluteFiles = args.files.map((file) => path.resolve(file));
    context = loadContextFromFiles(absoluteFiles, args.task);
  } else {
    const stdin = fs.readFileSync(0, "utf8");
    context = loadContextFromFiles([{ name: "stdin", content: stdin }], args.task);
  }

  const report = analyzeContext(context, { task: args.task || context.currentTask || "" });
  if (args.packet || args.budget || args.budgetChars) {
    const optimized = optimizeContext(context, {
      task: args.task || context.currentTask || "",
      budgetTokens: args.budget,
      budgetChars: args.budgetChars,
      profile: args.profile,
    });
    if (args.json) {
      process.stdout.write(`${JSON.stringify(optimized, null, 2)}\n`);
    } else if (args.format === "messages") {
      process.stdout.write(`${JSON.stringify(optimized.messages, null, 2)}\n`);
    } else {
      process.stdout.write(`${optimized.packet}\n`);
    }
    return;
  }

  if (args.cleaned) {
    const cleaned = cleanContext(context, report);
    const cleanedReport = analyzeContext(cleaned, { task: args.task || context.currentTask || "" });
    const payload = { before: report, after: cleanedReport, cleaned };
    process.stdout.write(args.json ? `${JSON.stringify(payload, null, 2)}\n` : `${formatReport(report, cleanedReport)}\n`);
    return;
  }

  process.stdout.write(args.json ? `${JSON.stringify(report, null, 2)}\n` : `${formatReport(report)}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
