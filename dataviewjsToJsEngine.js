#!/usr/bin/env node
// Converts dataviewjs code blocks that only run a vault script into JS Engine
// code blocks that run the same script with JS Engine's own file runner.
//
//   ```dataviewjs                                 ```js-engine
//   eval(await dv.io.load("Scripts/x.js"));  →    const script = "Scripts/x.js";
//   ```                                           const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//                                                 return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//                                                 ```
//
// The script itself must already be written for JS Engine (use `container`,
// `context`, `component`, `app`, `obsidian` instead of Dataview's `dv`). A block
// whose script still uses `dv` is left alone and reported, so nothing is converted
// into a block that would break.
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
// What gets converted: a dataviewjs block whose lines are all one of
//   eval(await dv.io.load("<path>"))     (optional semicolon, any quote style)
//   await dv.view("<path>")              (no extra arguments; <path>.js or <path>/view.js)
//   const <name> = <string, number or true/false>;   → passed to the script as context.<name>
//   blank lines and // comments
// A block that runs several scripts becomes one js-engine block per script.
// Blocks inside callouts/blockquotes are handled. Any other dataviewjs block is
// left alone and listed at the end, with the reason, so you can convert it by hand.

"use strict";
const fs = require("fs");
const path = require("path");
const { parseArgs, collectFiles, col } = require("./cliCommon.js");

const OPEN = /^((?:[ \t]*>)*[ \t]*)(`{3,}|~{3,})[ \t]*dataviewjs[ \t]*$/i;
const STR = String.raw`(["'\x60])((?:(?!\1)[^\\]|\\.)+)\1`;
const EVAL_LINE = new RegExp(String.raw`^\s*eval\(\s*await\s+dv\.io\.load\(\s*${STR}\s*\)\s*\)\s*;?\s*$`);
const VIEW_LINE = new RegExp(String.raw`^\s*await\s+dv\.view\(\s*${STR}\s*\)\s*;?\s*$`);
const CONST_LINE = /^\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|-?\d+(?:\.\d+)?|true|false)\s*;?\s*$/;
const NEUTRAL_LINE = /^\s*(\/\/.*)?$/;

// The js-engine block body that runs `script` (vault path), with extra context values.
function jsEngineBody(script, overrides = {}) {
  const extra = Object.keys(overrides).length
    ? `, contextOverrides: { ${Object.entries(overrides).map(([k, v]) => `${k}: ${v}`).join(", ")} }`
    : "";
  return [
    `const script = ${JSON.stringify(script)};`,
    `const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);`,
    `return (await engine.internal.executeFile(script, { component, container, context: ctx${extra} })).result;`,
  ];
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

const unescapeJs = (s) => s.replace(/\\(.)/g, "$1");

// Checks the script a block runs. `vault` is the vault folder (null: don't check).
// Returns { path } with the vault path to run, or { reason } when it can't be converted.
// Memoised: many notes usually run the same few scripts.
const scriptChecks = new Map();
function resolveScript(raw, kind, vault) {
  const key = JSON.stringify([raw, kind, vault]);
  if (!scriptChecks.has(key)) scriptChecks.set(key, checkScript(raw, kind, vault));
  return scriptChecks.get(key);
}

function checkScript(raw, kind, vault) {
  const p = raw.replace(/^\/+/, "");
  // dv.view("x") runs x.js, or x/view.js when x is a folder.
  const candidates = kind === "view" ? (p.endsWith(".js") ? [p] : [`${p}.js`, `${p}/view.js`]) : [p];
  if (!vault) return { path: candidates[0] };
  const found = candidates.find(c => fs.existsSync(path.join(vault, c)) && fs.statSync(path.join(vault, c)).isFile());
  if (!found) return { reason: `script not found: ${candidates.join(" or ")}` };
  const code = fs.readFileSync(path.join(vault, found), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n").filter(l => !/^\s*\/\//.test(l)).join("\n");
  if (/\bdv\s*\.|\bdataview\s*\./.test(code)) return { reason: `${found} still uses Dataview's dv; convert the script first` };
  return { path: found };
}

// Returns { newText, converted: [{line, scripts}], others: [{line, reason}] }.
// `vault` is used to check the scripts; null skips the check.
function convertText(text, vault = null) {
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
    const comments = [], scripts = [], overrides = {};
    let reason = null;
    for (const l of inner) {
      let m;
      if ((m = l.match(EVAL_LINE))) scripts.push({ raw: unescapeJs(m[2]), kind: "eval" });
      else if ((m = l.match(VIEW_LINE))) scripts.push({ raw: unescapeJs(m[2]), kind: "view" });
      else if ((m = l.match(CONST_LINE))) {
        if (scripts.length) { reason = `"${l.trim()}" comes after the script it's meant for`; break; }
        overrides[m[1]] = m[2].startsWith("'") ? JSON.stringify(unescapeJs(m[2].slice(1, -1))) : m[2];
      }
      else if (NEUTRAL_LINE.test(l)) { if (l.trim()) comments.push(l.trim()); }
      else { reason = `not just a script call: ${l.trim()}`; break; }
    }
    if (!reason && !scripts.length) reason = "doesn't run a script";

    const resolved = [];
    if (!reason) {
      for (const s of scripts) {
        const r = resolveScript(s.raw, s.kind, vault);
        if (r.reason) { reason = r.reason; break; }
        resolved.push(r.path);
      }
    }

    if (reason) {
      others.push({ line: i + 1, reason });
      out.push(...lines.slice(i, close + 1));
    } else {
      const bodyPrefix = prefix.includes(">") ? prefix.replace(/[ \t]*$/, " ") : prefix;
      resolved.forEach((script, k) => {
        out.push(`${prefix}${fence}js-engine`);
        if (k === 0) for (const c of comments) out.push(`${bodyPrefix}${c}`);
        for (const l of jsEngineBody(script, overrides)) out.push(`${bodyPrefix}${l}`);
        out.push(`${prefix}${fence}`);
      });
      converted.push({ line: i + 1, scripts: resolved, overrides });
    }
    i = close;
  }

  return { newText: bom + out.join(eol), converted, others };
}

function main() {
  const opts = parseArgs(process.argv.slice(2), __filename);
  const { vault, files } = collectFiles(opts);
  const checked = files.length;
  let nFiles = 0, nBlocks = 0;
  const leftAlone = [];

  for (const { file: f, rel: r } of files) {
    const text = fs.readFileSync(f, "utf8");
    if (!/dataviewjs/i.test(text)) continue;
    const res = convertText(text, vault);
    for (const o of res.others) leftAlone.push({ file: r, ...o });
    if (!res.converted.length) continue;

    nFiles++;
    nBlocks += res.converted.length;
    if (opts.write) fs.writeFileSync(f, res.newText, "utf8");
    if (opts.quiet) continue;
    console.log(col("1", r));
    for (const c of res.converted) {
      const extra = Object.keys(c.overrides).length
        ? col("2", `  (${Object.entries(c.overrides).map(([k, v]) => `${k} = ${v}`).join(", ")})`) : "";
      console.log(`  line ${c.line}: ${c.scripts.join(", ")}${extra}`);
    }
  }

  if (leftAlone.length && !opts.quiet) {
    console.log();
    console.log(col("33", `Left ${leftAlone.length} other dataviewjs block${leftAlone.length === 1 ? "" : "s"} unchanged:`));
    for (const o of leftAlone) console.log(`  ${o.file}:${o.line}  ${col("2", o.reason)}`);
  }
  console.log();
  const blocks = `${nBlocks} block${nBlocks === 1 ? "" : "s"} in ${nFiles} file${nFiles === 1 ? "" : "s"}`;
  console.log(opts.write
    ? `Checked ${checked} notes: converted ${blocks}.`
    : `Checked ${checked} notes: ${blocks} would be converted. Dry run — re-run with --write to apply.`);
}

if (require.main === module) main();

module.exports = { convertText, jsEngineBody };
