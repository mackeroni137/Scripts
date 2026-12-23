#!/usr/bin/env node
// Converts dataviewjs code blocks that only load a script with eval into
// JS Engine code blocks that do the same thing.
//
//   ```dataviewjs                                  ```js-engine
//   eval(await dv.io.load("Scripts/x.js"));   →    const dv = app.plugins.plugins.dataview.localApi(context.file.path, component, container);
//   ```                                            eval(await dv.io.load("Scripts/x.js"));
//                                                  ```
//
// The first line builds the same `dv` object a dataviewjs block gets (tied to the
// note, the block's element and its lifecycle), so the loaded scripts run unchanged.
// Dataview must stay installed and enabled.
//
// Usage:
//   node Scripts/dataviewjsToJsEngine.js [vault-or-files...] [options]
//
//   With no path, the vault is assumed to be the folder above this script.
//   Runs as a dry run by default: it shows what would change and touches nothing.
//
// Options:
//   --write              actually rewrite the files
//   --ignore <prefix>    skip paths starting with this (relative to the vault); repeatable
//   --quiet              only print the summary
//
// What gets converted: a dataviewjs block whose lines are all either
//   eval(await dv.io.load("<path>"))    (optional semicolon, any quote style)
// or blank lines or // comments. Blocks inside callouts/blockquotes are handled.
// Any other dataviewjs block is left alone and listed at the end, so you can
// convert it by hand.

"use strict";
const fs = require("fs");
const path = require("path");
const { findVaultRoot, walk } = require("./validateFrontmatter.js");

const DV_SHIM = "const dv = app.plugins.plugins.dataview.localApi(context.file.path, component, container);";
const OPEN = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})[ \t]*dataviewjs[ \t]*$/i;
const EVAL_LINE = /^\s*eval\(\s*await\s+dv\.io\.load\(\s*(["'`])([^"'`]+)\1\s*\)\s*\)\s*;?\s*$/;
const NEUTRAL_LINE = /^\s*(\/\/.*)?$/;

function parseArgs(argv) {
  const opts = { paths: [], ignore: [], write: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") opts.write = true;
    else if (a === "--quiet" || a === "-q") opts.quiet = true;
    else if (a === "--ignore") opts.ignore.push(argv[++i]);
    else if (a === "--help" || a === "-h") { printHelp(); process.exit(0); }
    else if (a.startsWith("-")) { console.error(`Unknown option: ${a}`); process.exit(2); }
    else opts.paths.push(a);
  }
  if (opts.ignore.includes(undefined)) { console.error("--ignore needs a value"); process.exit(2); }
  return opts;
}

function printHelp() {
  const src = fs.readFileSync(__filename, "utf8").split("\n");
  console.log(src.slice(1, src.findIndex((l) => l.startsWith('"use strict"')) - 1).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
}

// Strips a callout/blockquote prefix like "> " so body lines can be matched.
// Returns null when the line doesn't carry the same number of '>' markers.
function stripPrefix(line, prefix) {
  const depth = (prefix.match(/>/g) || []).length;
  let rest = line;
  for (let i = 0; i < depth; i++) {
    const m = rest.match(/^[ \t]*>/);
    if (!m) return null;
    rest = rest.slice(m[0].length);
  }
  return depth ? rest.replace(/^[ \t]?/, "") : rest;
}

// Returns { newText, converted: [{line, scripts}], others: [{line, first}] }.
function convertText(text) {
  const bom = text.charCodeAt(0) === 0xfeff ? "﻿" : "";
  const body = bom ? text.slice(1) : text;
  const eol = body.includes("\r\n") ? "\r\n" : "\n";
  const lines = body.split(/\r?\n/);
  const out = [];
  const converted = [], others = [];

  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(OPEN);
    if (!open) { out.push(lines[i]); continue; }
    const [, prefix, fence] = open;

    // Find the closing fence: same character, at least as long, same prefix depth.
    const closeRe = new RegExp(`^[ \\t]*\\${fence[0]}{${fence.length},}[ \\t]*$`);
    let close = -1;
    for (let j = i + 1; j < lines.length; j++) {
      const s = stripPrefix(lines[j], prefix);
      if (s === null) break;            // left the callout: block is unterminated there
      if (closeRe.test(s)) { close = j; break; }
    }
    if (close === -1) { out.push(lines[i]); continue; }

    const inner = lines.slice(i + 1, close).map((l) => stripPrefix(l, prefix));
    const scripts = [];
    let ok = true;
    for (const l of inner) {
      const m = l.match(EVAL_LINE);
      if (m) scripts.push(m[2]);
      else if (!NEUTRAL_LINE.test(l)) { ok = false; break; }
    }

    if (!ok || !scripts.length) {
      const first = inner.find((l) => l.trim() && !NEUTRAL_LINE.test(l)) ?? "(empty)";
      others.push({ line: i + 1, first: first.trim() });
      out.push(...lines.slice(i, close + 1));
    } else {
      // Keep the original body lines (and their prefixes) as they were; only
      // the fence language changes and the dv line is added.
      const bodyPrefix = prefix.includes(">") ? prefix.replace(/[ \t]*$/, " ") : prefix;
      out.push(`${prefix}${fence}js-engine`);
      out.push(`${bodyPrefix}${DV_SHIM}`);
      out.push(...lines.slice(i + 1, close + 1));
      converted.push({ line: i + 1, scripts });
    }
    i = close;
  }

  return { newText: bom + out.join(eol), converted, others };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = opts.paths.length ? opts.paths : [path.join(__dirname, "..")];

  let vault = null;
  const files = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) { console.error(`Not found: ${t}`); process.exit(2); }
    const dir = fs.statSync(t).isDirectory() ? t : path.dirname(t);
    vault ??= findVaultRoot(dir, ".obsidian") ?? path.resolve(dir);
    if (fs.statSync(t).isDirectory()) walk(t, files);
    else files.push(t);
  }
  const rel = (f) => path.relative(vault, path.resolve(f)).split(path.sep).join("/");
  const ignored = (r) => opts.ignore.some((p) => r === p.replace(/\/+$/, "") || r.startsWith(p.replace(/\/+$/, "") + "/"));

  const tty = process.stdout.isTTY;
  const col = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
  let checked = 0, nFiles = 0, nBlocks = 0;
  const leftAlone = [];

  for (const f of [...new Set(files.map((f) => path.resolve(f)))].sort()) {
    const r = rel(f);
    if (ignored(r)) continue;
    checked++;
    const text = fs.readFileSync(f, "utf8");
    if (!/dataviewjs/i.test(text)) continue;
    const res = convertText(text);
    for (const o of res.others) leftAlone.push({ file: r, ...o });
    if (!res.converted.length) continue;

    nFiles++;
    nBlocks += res.converted.length;
    if (opts.write) fs.writeFileSync(f, res.newText, "utf8");
    if (opts.quiet) continue;
    console.log(col("1", r));
    for (const c of res.converted) console.log(`  line ${c.line}: ${c.scripts.join(", ")}`);
  }

  if (leftAlone.length && !opts.quiet) {
    console.log();
    console.log(col("33", `Left ${leftAlone.length} other dataviewjs block${leftAlone.length === 1 ? "" : "s"} unchanged:`));
    for (const o of leftAlone) console.log(`  ${o.file}:${o.line}  ${col("2", o.first)}`);
  }
  console.log();
  const blocks = `${nBlocks} block${nBlocks === 1 ? "" : "s"} in ${nFiles} file${nFiles === 1 ? "" : "s"}`;
  console.log(opts.write
    ? `Checked ${checked} notes: converted ${blocks}.`
    : `Checked ${checked} notes: ${blocks} would be converted. Dry run — re-run with --write to apply.`);
}

if (require.main === module) main();

module.exports = { convertText };
