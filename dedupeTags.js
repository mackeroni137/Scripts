#!/usr/bin/env node
// Merges duplicate tag properties in note frontmatter into a single `tags` list and
// removes repeated tags.
//
//   ---                         ---
//   tags: [journal, daily]      tags:
//   title: Monday        →        - journal
//   Tags:                         - daily
//     - Journal                   - review
//     - review                  title: Monday
//   ---                         ---
//
// Usage:
//   node Scripts/dedupeTags.js [vault-or-files...] [options]
//
//   With no path, the vault is assumed to be the folder above this script.
//   Runs as a dry run by default: it shows what would change and touches nothing.
//
// Options:
//   --write              actually rewrite the files
//   --ignore <prefix>    skip paths starting with this (relative to the vault); repeatable
//   --quiet              only print the summary
//
// What counts as a duplicate:
//   - more than one top-level `tags` / `tag` property, in any letter case
//   - the same tag listed twice; tags are compared case-insensitively and with any
//     leading '#' removed, as Obsidian does. The first spelling is kept.
//
// Only the tag properties are rewritten; every other line of the file is left as is.
// Each rewritten frontmatter is re-checked with validateFrontmatter.js before saving,
// and the file is skipped if the result would be worse or the tags don't come out right.

"use strict";
const fs = require("fs");
const { splitMapping, splitFlowItems, findQuoteEnd, unquote } = require("./validateFrontmatter.js");
const { parseArgs, collectFiles, col, splitFrontmatter, joinFrontmatter, yamlErrors } = require("./cliCommon.js");

const TAG_KEY = /^tags?$/i;

class Skip extends Error {}

// Turns '#a #b' / 'a, b' (a comment someone meant as tags, or a scalar tags value) into tags.
const splitWords = (s) => s.split(/[\s,]+/).map((t) => t.replace(/^#+/, "")).filter(Boolean);

function stripComment(s) {
  const hash = s.search(/[ \t]#/);
  return hash >= 0 ? s.slice(0, hash).trimEnd() : s;
}

// Reads one scalar (a list item or inline value). Returns { values, recovered }.
function readScalar(s, split) {
  if (/<%|\{\{/.test(s)) throw new Skip("tags contain template syntax (<% %> or {{ }})");
  if (s === "" || /^(~|null|Null|NULL)$/.test(s)) return { values: [] };
  // `- #foo` is a YAML comment (an empty item) but clearly meant as the tag 'foo'
  if (s[0] === "#") return /^#\S/.test(s) ? { values: splitWords(s), recovered: true } : { values: [] };
  if (s[0] === '"' || s[0] === "'") {
    const end = findQuoteEnd(s, 1, s[0]);
    if (end < 0) throw new Skip("a quoted tag runs over several lines");
    const rest = s.slice(end + 1).trim();
    if (rest && !rest.startsWith("#")) throw new Skip(`unexpected text after a quoted tag: ${rest}`);
    const v = unquote(s.slice(0, end + 1)).trim();
    return { values: split ? splitWords(v) : [v] };
  }
  if (/^[[\]{}|>&*!@`%]/.test(s) || /^-(\s|$)/.test(s)) throw new Skip(`can't safely read tag value: ${s}`);
  const v = stripComment(s);
  return { values: split ? splitWords(v) : [v] };
}

// Extracts the tags from one tag property (its key line plus any lines belonging to it).
function readTagProperty(lines, value) {
  const out = { values: [], recovered: false, itemIndent: null };
  const add = (r) => { out.values.push(...r.values); if (r.recovered) out.recovered = true; };

  if (/<%|\{\{/.test([value, ...lines].join(""))) throw new Skip("tags contain template syntax (<% %> or {{ }})");
  if (value.startsWith("[")) {
    const text = [value, ...lines].map(stripComment).join("\n").trim();
    if (!text.endsWith("]")) throw new Skip("tags list in [...] form isn't closed where expected");
    for (const item of splitFlowItems(text)) {
      if (item.kind === "complex") throw new Skip("tags list contains a nested list or object");
      if (item.kind === "scalar") out.values.push(...(item.quoted ? [item.value] : [item.value.replace(/^#+/, "")]));
    }
    return out;
  }
  if (value !== "" && !value.startsWith("#")) {
    if (lines.some((l) => l.trim() && !l.trim().startsWith("#"))) throw new Skip("tags value continues over several lines");
    add(readScalar(value, true));
    return out;
  }

  if (value) add(readScalar(value, true)); // `tags: #a #b`
  for (const l of lines) {
    const t = l.trim();
    if (t === "" || /^#(\s|$)/.test(t)) continue;
    const m = /^(\s*)-(?:[ \t]+(.*))?$/.exec(l);
    if (!m) {
      if (t.startsWith("#")) { add(readScalar(t, true)); continue; }
      throw new Skip(`unexpected line inside tags: ${t}`);
    }
    out.itemIndent ??= m[1];
    add(readScalar((m[2] ?? "").trim(), false));
  }
  return out;
}

// Finds every top-level tag property. Returns [{ start, end, key, ... }] with body-line indices.
function findTagProperties(body) {
  const props = [];
  for (let i = 0; i < body.length; i++) {
    if (/^[\s#-]/.test(body[i]) || body[i] === "") continue;
    const kv = splitMapping(body[i]);
    if (!kv || !TAG_KEY.test(kv.key)) continue;
    let end = i + 1;
    while (end < body.length && (body[end].trim() === "" || /^[\s#-]/.test(body[end]))) end++;
    while (end > i + 1 && (body[end - 1].trim() === "" || body[end - 1].startsWith("#"))) end--;
    props.push({ start: i, end, key: kv.key, line: i + 2, ...readTagProperty(body.slice(i + 1, end), kv.value) });
  }
  return props;
}

const formatTag = (t) => (/^[\p{L}\p{N}\p{M}_\-/.]+$/u.test(t) && !/^-(\s|$)/.test(t) ? t : JSON.stringify(t));

// Throws Skip unless `newBody` adds no YAML errors to `body` (ignoring errors that
// `expected(msg)` says the rewrite is meant to fix) and has exactly one tag
// property that reads back as exactly `tags`.
function verifyTagRewrite(body, newBody, tags, expected = () => false) {
  const before = yamlErrors(body).errors.filter((m) => !expected(m));
  const after = yamlErrors(newBody);
  if (after.errors.length > before.length) throw new Skip(`rewrite would introduce a YAML error (${after.errors[after.errors.length - 1]})`);
  const tagProps = after.props.filter((p) => TAG_KEY.test(p.key));
  const got = tagProps[0]?.items?.map((it) => it.value) ?? [];
  if (tagProps.length !== 1 || JSON.stringify(got) !== JSON.stringify(tags)) throw new Skip("rewritten tags didn't read back correctly");
}

function dedupeFile(file) {
  const fm = splitFrontmatter(fs.readFileSync(file, "utf8"));
  if (!fm) return null;
  const { body } = fm;

  const props = findTagProperties(body);
  if (props.length === 0) return null;

  const seen = new Map();
  for (const t of props.flatMap((p) => p.values)) {
    const k = t.replace(/^#+/, "").trim();
    if (k && !seen.has(k.toLowerCase())) seen.set(k.toLowerCase(), k);
  }
  const tags = [...seen.values()];
  const total = props.reduce((n, p) => n + p.values.filter((v) => v.replace(/^#+/, "").trim()).length, 0);
  const removed = total - tags.length;
  if (props.length === 1 && removed === 0) return null;

  // Write the merged list where the first tag property was, drop the others.
  const indent = props.find((p) => p.itemIndent !== null)?.itemIndent ?? "  ";
  const replacement = tags.length ? ["tags:", ...tags.map((t) => `${indent}- ${formatTag(t)}`)] : ["tags:"];
  const drop = new Set(props.flatMap((p) => Array.from({ length: p.end - p.start }, (_, k) => p.start + k)));
  const newBody = [];
  body.forEach((l, i) => {
    if (i === props[0].start) newBody.push(...replacement);
    if (!drop.has(i)) newBody.push(l);
  });

  verifyTagRewrite(body, newBody, tags, (m) => /^duplicate property 'tags?'/i.test(m));

  const newText = joinFrontmatter(fm, newBody);
  return { props, tags, removed, recovered: props.some((p) => p.recovered), newText };
}

function main() {
  const opts = parseArgs(process.argv.slice(2), __filename);
  const { files } = collectFiles(opts);
  const changed = [], skipped = [];
  const checked = files.length;

  for (const { file: f, rel: r } of files) {
    let res;
    try { res = dedupeFile(f); } catch (e) {
      if (!(e instanceof Skip)) throw e;
      skipped.push({ file: r, reason: e.message });
      continue;
    }
    if (!res) continue;
    changed.push(r);
    if (opts.write) fs.writeFileSync(f, res.newText, "utf8");
    if (opts.quiet) continue;

    const what = [];
    if (res.props.length > 1) what.push(`${res.props.length} tag properties merged`);
    if (res.removed) what.push(`${res.removed} duplicate tag${res.removed === 1 ? "" : "s"} removed`);
    console.log(`${col("1", r)}  ${col("2", `(${what.join(", ")})`)}`);
    for (const p of res.props) console.log(`  ${col("31", "-")} line ${p.line}: ${p.key}: ${p.values.join(", ") || "(empty)"}`);
    console.log(`  ${col("32", "+")} tags: ${res.tags.join(", ") || "(empty)"}`);
    if (res.recovered) console.log(`  ${col("33", "note:")} kept tags written as '#tag' that YAML had been reading as comments`);
    console.log();
  }

  if (skipped.length) {
    console.log(col("33", `Skipped ${skipped.length} file${skipped.length === 1 ? " that needs" : "s that need"} fixing by hand:`));
    for (const s of skipped) console.log(`  ${s.file}: ${s.reason}`);
    console.log();
  }
  const n = changed.length;
  console.log(opts.write
    ? `Checked ${checked} notes: rewrote ${n} file${n === 1 ? "" : "s"}.`
    : `Checked ${checked} notes: ${n} file${n === 1 ? "" : "s"} would be changed. Dry run — re-run with --write to apply.`);
}

if (require.main === module) main();

module.exports = { dedupeFile, findTagProperties, formatTag, verifyTagRewrite, Skip };
