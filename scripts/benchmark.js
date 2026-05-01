#!/usr/bin/env node

const path = require("node:path");
const { analyzeContext, cleanContext, loadContextFromFiles } = require("../src/index");

function parseArgs(argv) {
  const args = { file: argv[0], task: "" };
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === "--task") args.task = argv[++i] || "";
  }
  return args;
}

function percentChange(before, after) {
  if (before === 0) return "n/a";
  return `${(((after - before) / before) * 100).toFixed(1)}%`;
}

const args = parseArgs(process.argv.slice(2));
if (!args.file) {
  process.stderr.write("Usage: node scripts/benchmark.js <context.json> --task \"task\"\n");
  process.exit(1);
}

const input = loadContextFromFiles([path.resolve(args.file)], args.task);
const before = analyzeContext(input, { task: args.task || input.currentTask || "" });
const cleaned = cleanContext(input, before);
const after = analyzeContext(cleaned, { task: before.task });

const rows = [
  ["metric", "before", "after", "change"],
  ["quality score", before.qualityScore, after.qualityScore, `${after.qualityScore - before.qualityScore}`],
  ["estimated tokens", before.tokenCount, after.tokenCount, percentChange(before.tokenCount, after.tokenCount)],
  ["context items", before.itemCount, after.itemCount, percentChange(before.itemCount, after.itemCount)],
  ["total issues", before.issues.length, after.issues.length, percentChange(before.issues.length, after.issues.length)],
  ["token waste", before.estimatedTokenWaste, after.estimatedTokenWaste, percentChange(before.estimatedTokenWaste, after.estimatedTokenWaste)],
  ["contradictions", before.counts.contradiction || 0, after.counts.contradiction || 0, ""],
  ["injection risks", before.counts.injection || 0, after.counts.injection || 0, ""],
  ["duplicates", before.counts.duplicate || 0, after.counts.duplicate || 0, ""],
  ["stale-looking", before.counts.stale || 0, after.counts.stale || 0, ""],
  ["buried relevant", before.counts.buried || 0, after.counts.buried || 0, ""],
  ["irrelevant heavy", before.counts.irrelevant || 0, after.counts.irrelevant || 0, ""],
];

const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => String(row[column]).length)));
for (const row of rows) {
  process.stdout.write(row.map((cell, index) => String(cell).padEnd(widths[index])).join("  "));
  process.stdout.write("\n");
}

process.stdout.write("\nrecommended drops:\n");
for (const id of before.recommendedDrops) process.stdout.write(`- ${id}\n`);
