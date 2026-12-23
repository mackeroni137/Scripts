#!/usr/bin/env node
// Finds notes whose only tag is `workout` and adds a `log` tag.
//
//   ---                         ---
//   tags:                       tags:
//     - workout        →          - workout
//   Sets: 3                       - log
//   ---                         Sets: 3
//                               ---
//
// Usage:
//   node Scripts/addLogTag.js [vault-or-files...] [options]
//
//   With no path, the vault is assumed to be the folder above this script.
//   Runs as a dry run by default: it shows what would change and touches nothing.
//
// Options:
//   --write              actually rewrite the files
//   --ignore <prefix>    skip paths starting with this (relative to the vault); repeatable
//   --quiet              only print the summary
//
// A note matches when its frontmatter has one tag property (`tags` / `tag`, any case)
// whose only tag is `workout` (compared case-insensitively, a leading '#' ignored).
// Notes with other tags as well, or with no tags, are left alone. Notes with several
// tag properties are reported as skipped; run dedupeTags.js on them first.
//
// Only the tag property is rewritten, as a block list; every other line is left as is.
// Each rewritten frontmatter is re-checked with validateFrontmatter.js before saving.

"use strict";
const fs = require("fs");
const { parseArgs, collectFiles, col, splitFrontmatter, joinFrontmatter } = require("./cliCommon.js");
const { findTagProperties, formatTag, verifyTagRewrite, Skip } = require("./dedupeTags.js");

const ONLY_TAG = "workout";
const NEW_TAG = "log";

const norm = (t) => t.replace(/^#+/, "").trim().toLowerCase();

// Returns null if the file doesn't match, or { tags, newText } with the rewrite.
function addLogTag(file) {
  const fm = splitFrontmatter(fs.readFileSync(file, "utf8"));
  if (!fm) return null;
  const { body } = fm;

  // Cheap pre-filter so unrelated notes with odd tags aren't reported as skipped.
  if (!/workout/i.test(body.join("\n"))) return null;

  const props = findTagProperties(body);
  if (props.length === 0) return null;
  const all = props.flatMap((p) => p.values).map(norm).filter(Boolean);
  if (all.length === 0 || all.some((t) => t !== ONLY_TAG)) return null;
  if (props.length > 1) throw new Skip("has several tag properties; run dedupeTags.js first");

  const prop = props[0];
  const original = prop.values.find((v) => norm(v) === ONLY_TAG).replace(/^#+/, "").trim();
  const tags = [original, NEW_TAG];
  const indent = prop.itemIndent ?? "  ";
  const newBody = [
    ...body.slice(0, prop.start),
    `${prop.key}:`,
    ...tags.map((t) => `${indent}- ${formatTag(t)}`),
    ...body.slice(prop.end),
  ];

  verifyTagRewrite(body, newBody, tags);

  return { tags, line: prop.line, newText: joinFrontmatter(fm, newBody) };
}

function main() {
  const opts = parseArgs(process.argv.slice(2), __filename);
  const { files } = collectFiles(opts);
  const changed = [], skipped = [];
  const checked = files.length;

  for (const { file: f, rel: r } of files) {
    let res;
    try { res = addLogTag(f); } catch (e) {
      if (!(e instanceof Skip)) throw e;
      skipped.push({ file: r, reason: e.message });
      continue;
    }
    if (!res) continue;
    changed.push(r);
    if (opts.write) fs.writeFileSync(f, res.newText, "utf8");
    if (!opts.quiet) console.log(`${col("1", r)}  ${col("2", `line ${res.line}:`)} ${col("32", `+ ${NEW_TAG}`)}`);
  }

  if (changed.length && !opts.quiet) console.log();
  if (skipped.length) {
    console.log(col("33", `Skipped ${skipped.length} file${skipped.length === 1 ? " that needs" : "s that need"} fixing by hand:`));
    for (const s of skipped) console.log(`  ${s.file}: ${s.reason}`);
    console.log();
  }
  const n = changed.length;
  console.log(opts.write
    ? `Checked ${checked} notes: added '${NEW_TAG}' to ${n} file${n === 1 ? "" : "s"}.`
    : `Checked ${checked} notes: ${n} file${n === 1 ? "" : "s"} would get '${NEW_TAG}'. Dry run — re-run with --write to apply.`);
}

if (require.main === module) main();

module.exports = { addLogTag };
