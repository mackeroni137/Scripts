// cliCommon.js
// Shared plumbing for the Node command-line tools in this folder
// (dedupeTags.js, addLogTag.js, dataviewjsToJsEngine.js).

"use strict";
const fs = require("fs");
const path = require("path");
const { checkYaml, findVaultRoot, walk } = require("./validateFrontmatter.js");

// Parses [paths...] --write --quiet --ignore <prefix>. `script` is the tool's
// __filename; its header comment is printed for --help.
function parseArgs(argv, script) {
  const opts = { paths: [], ignore: [], write: false, quiet: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") opts.write = true;
    else if (a === "--quiet" || a === "-q") opts.quiet = true;
    else if (a === "--ignore") opts.ignore.push(argv[++i]);
    else if (a === "--help" || a === "-h") { printHelp(script); process.exit(0); }
    else if (a.startsWith("-")) { console.error(`Unknown option: ${a}`); process.exit(2); }
    else opts.paths.push(a);
  }
  if (opts.ignore.includes(undefined)) { console.error("--ignore needs a value"); process.exit(2); }
  return opts;
}

// Prints the comment block at the top of `script`, up to "use strict".
function printHelp(script) {
  const src = fs.readFileSync(script, "utf8").split("\n");
  console.log(src.slice(1, src.findIndex((l) => l.startsWith('"use strict"')) - 1).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
}

// The files to process: every file under opts.paths (default: the vault above this
// folder), deduped, sorted, minus --ignore'd ones. Returns [{ file, rel }], where rel
// is the vault-relative path with forward slashes.
function collectFiles(opts) {
  const targets = opts.paths.length ? opts.paths : [path.join(__dirname, "..")];
  let vault = null;
  const files = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) { console.error(`Not found: ${t}`); process.exit(2); }
    const isDir = fs.statSync(t).isDirectory();
    const dir = isDir ? t : path.dirname(t);
    vault ??= findVaultRoot(dir, ".obsidian") ?? path.resolve(dir);
    if (isDir) walk(t, files);
    else files.push(t);
  }
  const rel = (f) => path.relative(vault, path.resolve(f)).split(path.sep).join("/");
  const prefixes = opts.ignore.map((p) => p.replace(/\/+$/, ""));
  const ignored = (r) => prefixes.some((p) => r === p || r.startsWith(p + "/"));
  const list = [...new Set(files.map((f) => path.resolve(f)))].sort()
    .map((file) => ({ file, rel: rel(file) }))
    .filter((e) => !ignored(e.rel));
  return { vault, files: list };
}

// ANSI color, only when writing to a terminal.
const col = (code, s) => (process.stdout.isTTY ? `\x1b[${code}m${s}\x1b[0m` : s);

// Splits a note into its frontmatter lines. Returns null when there is no frontmatter,
// else { bom, eol, lines, close, body } where body = lines between the fences and
// join(bom, lines, newBody) rebuilds the note with a new frontmatter body.
function splitFrontmatter(text) {
  const bom = text.startsWith("﻿") ? "﻿" : "";
  if (bom) text = text.slice(1);
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  if (lines[0].trimEnd() !== "---") return null;
  const close = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "---");
  if (close < 0) return null;
  return { bom, eol, lines, close, body: lines.slice(1, close) };
}

function joinFrontmatter({ bom, eol, lines, close }, newBody) {
  return bom + [...lines.slice(0, 1), ...newBody, ...lines.slice(close)].join(eol);
}

// YAML errors in a frontmatter body, and the parsed properties.
function yamlErrors(body) {
  const errors = [];
  const props = checkYaml(body, 2, (ln, lvl, msg) => lvl === "error" && errors.push(msg));
  return { errors, props };
}

module.exports = { parseArgs, printHelp, collectFiles, col, splitFrontmatter, joinFrontmatter, yamlErrors };
