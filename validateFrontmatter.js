#!/usr/bin/env node
// Validates the YAML frontmatter (properties) of every note in an Obsidian vault
// and reports anything that is broken or that Obsidian will misread.
//
// Usage:
//   node Scripts/validateFrontmatter.js [vault-or-files...] [options]
//
//   With no path, the vault is assumed to be the folder above this script.
//
// Options:
//   --errors-only        only report errors (hide warnings)
//   --verbose            also report informational notes
//   --strict             exit non-zero on warnings as well as errors
//   --json               machine-readable output
//   --include-templates  also check the Templates / Templater folders (skipped by default,
//                        since unrendered template syntax isn't valid YAML)
//   --ignore <prefix>    skip paths starting with this (relative to the vault); repeatable
//   --config-dir <name>  vault config folder (default: .obsidian)
//
// Exit code: 0 = clean, 1 = problems found, 2 = bad usage.
//
// No dependencies. If the `yaml` npm package happens to be resolvable it is also used as
// a second, spec-complete parser to catch anything the built-in checks miss.

"use strict";
const fs = require("fs");
const path = require("path");

let YAML = null;
try { YAML = require("yaml"); } catch { /* optional */ }

// ---------------------------------------------------------------------------
// CLI

function parseArgs(argv) {
  const opts = { paths: [], ignore: [], configDir: ".obsidian", errorsOnly: false, verbose: false,
    strict: false, json: false, includeTemplates: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--errors-only") opts.errorsOnly = true;
    else if (a === "--verbose" || a === "-v") opts.verbose = true;
    else if (a === "--strict") opts.strict = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--include-templates") opts.includeTemplates = true;
    else if (a === "--ignore") opts.ignore.push(argv[++i]);
    else if (a === "--config-dir") opts.configDir = argv[++i];
    else if (a === "--help" || a === "-h") { printHelp(); process.exit(0); }
    else if (a.startsWith("-")) { console.error(`Unknown option: ${a}`); process.exit(2); }
    else opts.paths.push(a);
  }
  if (opts.ignore.includes(undefined) || opts.configDir === undefined) {
    console.error("--ignore and --config-dir need a value"); process.exit(2);
  }
  return opts;
}

function printHelp() {
  const src = fs.readFileSync(__filename, "utf8").split("\n");
  console.log(src.slice(1, src.findIndex((l) => l.startsWith("// No dependencies"))).map((l) => l.replace(/^\/\/ ?/, "")).join("\n"));
}

// ---------------------------------------------------------------------------
// Vault discovery

function findVaultRoot(start, configDir) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, configDir))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; }
}

function loadVaultConfig(vault, configDir) {
  const cfg = path.join(vault, configDir);
  const types = readJson(path.join(cfg, "types.json"))?.types ?? {};
  const templateFolders = [
    readJson(path.join(cfg, "templates.json"))?.folder,
    readJson(path.join(cfg, "plugins", "templater-obsidian", "data.json"))?.templates_folder,
  ].filter(Boolean).map((f) => f.replace(/^\/+|\/+$/g, ""));
  // Obsidian matches property names case-insensitively
  const typeMap = new Map(Object.entries(types).map(([k, v]) => [k.toLowerCase(), v]));
  return { typeMap, templateFolders };
}

function walk(dir, out) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name.startsWith(".") || ent.name === "node_modules") continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) out.push(p);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Frontmatter extraction

function extractFrontmatter(text, report) {
  if (text.charCodeAt(0) === 0xfeff) {
    report(1, "info", "file starts with a byte-order mark (BOM)");
    text = text.slice(1);
  }
  const lines = text.split(/\r?\n/);
  const isLooseFence = (l) => l !== undefined && l.trimEnd() === "---";

  if (lines[0] !== "---") {
    if (isLooseFence(lines[0])) {
      report(1, "warning", "opening '---' has trailing whitespace; Obsidian may not recognise the frontmatter");
    } else {
      const first = lines.findIndex((l) => l.trim() !== "");
      if (first > 0 && isLooseFence(lines[first]) && /^\s*[^\s:#][^:]*:(\s|$)/.test(lines[first + 1] ?? "")) {
        report(first + 1, "warning", "frontmatter must start on the very first line; Obsidian ignores it when there are blank lines above '---'");
      }
      return null;
    }
  }

  let close = -1;
  for (let i = 1; i < lines.length; i++) {
    if (isLooseFence(lines[i])) {
      if (lines[i] !== "---") report(i + 1, "warning", "closing '---' has trailing whitespace");
      close = i;
      break;
    }
  }
  if (close < 0) {
    const dots = lines.findIndex((l, i) => i > 0 && l.trimEnd() === "...");
    report(1, "error", dots > 0
      ? `frontmatter is closed with '...' on line ${dots + 1}; Obsidian only accepts '---'`
      : "frontmatter is opened with '---' but never closed");
    return null;
  }

  // A second block right after the first (typically from applying a template to a note
  // that already had properties). Obsidian only reads the first one.
  let j = close + 1;
  while (j < lines.length && lines[j].trim() === "") j++;
  if (isLooseFence(lines[j]) && /^[^\s:#-][^:]*:(\s|$)/.test(lines[j + 1] ?? "")) {
    report(j + 1, "warning", "a second frontmatter block starts here; Obsidian only reads the first, so these properties are ignored (merge them into the first block)");
  }

  return { body: lines.slice(1, close), startLine: 2, raw: lines.slice(1, close).join("\n") };
}

// ---------------------------------------------------------------------------
// YAML structure checker
//
// A line-oriented checker for the block-style YAML used in frontmatter. It tracks
// indentation levels so it can find duplicate keys at every nesting depth, and it knows
// the common ways a value gets misread (unquoted ': ', '#', '[[links]]', '@', ...).

const VALID_ESCAPES = new Set(["0", "a", "b", "t", "\t", "n", "v", "f", "r", "e", " ", '"', "/", "\\", "N", "_", "L", "P"]);
const HEX_ESCAPES = { x: 2, u: 4, U: 8 };
const isSeqItem = (c) => /^-(\s|$)/.test(c);
const isNullWord = (s) => /^(~|null|Null|NULL)$/.test(s);

function findQuoteEnd(s, from, q) {
  for (let i = from; i < s.length; i++) {
    if (q === '"') {
      if (s[i] === "\\") { i++; continue; }
      if (s[i] === '"') return i;
    } else if (s[i] === "'") {
      if (s[i + 1] === "'") { i++; continue; }
      return i;
    }
  }
  return -1;
}

function unquote(s) {
  if (s[0] === "'") return s.slice(1, -1).replace(/''/g, "'");
  if (s[0] === '"') {
    try { return JSON.parse(s); } catch { return s.slice(1, -1); }
  }
  return s;
}

// Splits "key: value" (key may be quoted). Returns null if the line isn't a mapping entry.
function splitMapping(c) {
  if (c[0] === '"' || c[0] === "'") {
    const end = findQuoteEnd(c, 1, c[0]);
    if (end < 0) return null;
    const m = /^[ \t]*:(?:[ \t]+|$)/.exec(c.slice(end + 1));
    if (!m) return null;
    return { key: unquote(c.slice(0, end + 1)), value: c.slice(end + 1 + m[0].length).trim() };
  }
  if ("[{".includes(c[0]) || isSeqItem(c)) return null;
  const colon = c.search(/:(?=[ \t]|$)/);
  const hash = c.search(/[ \t]#/);
  if (colon < 0 || (hash >= 0 && hash < colon)) return null;
  return { key: c.slice(0, colon).trim(), value: c.slice(colon + 1).trim() };
}

// Splits the top-level items of a single-line flow sequence like [a, "b, c", d].
function splitFlowItems(text) {
  const inner = text.trim().slice(1, -1);
  const items = [];
  let depth = 0, q = null, cur = "";
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (q) {
      cur += ch;
      if (q === '"' && ch === "\\") { cur += inner[++i] ?? ""; continue; }
      if (ch === q) {
        if (q === "'" && inner[i + 1] === "'") { cur += inner[++i]; continue; }
        q = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") q = ch;
    else if ("[{".includes(ch)) depth++;
    else if ("]}".includes(ch)) depth--;
    else if (ch === "," && depth === 0) { items.push(cur.trim()); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items.map((s) => {
    if (s === "" || isNullWord(s)) return { kind: "null" };
    if ("[{".includes(s[0])) return { kind: "complex" };
    const quoted = s[0] === '"' || s[0] === "'";
    return { kind: "scalar", quoted, value: quoted ? unquote(s) : s };
  });
}

function checkYaml(body, startLine, report) {
  const props = [];        // top-level properties: { key, line, kind, value, quoted, items }
  const anchors = new Set();
  const rootKeys = new Map();
  const stack = [];        // { kind: 'map'|'seq', indent, keys, root, compact, prop, direct }
  let pending = null;      // the previous key/dash had no inline value; next line may be its child
  let lastPlain = null;    // previous value was a plain scalar (which may continue on the next line)
  let mode = null;         // inside a multi-line construct: block scalar, quoted string, or flow collection
  let ln = 0;
  const err = (msg) => report(ln, "error", msg);
  const warn = (msg) => report(ln, "warning", msg);
  const top = () => stack[stack.length - 1];

  function checkEscapes(s) {
    const re = /\\([\s\S])/g;
    let m;
    while ((m = re.exec(s))) {
      const ch = m[1];
      if (VALID_ESCAPES.has(ch)) continue;
      const n = HEX_ESCAPES[ch];
      if (n && new RegExp(`^[0-9a-fA-F]{${n}}`).test(s.slice(m.index + 2))) { re.lastIndex += n; continue; }
      err(`invalid escape '\\${ch}' inside a double-quoted value (common with Windows paths) — use single quotes or write '\\\\'`);
      return;
    }
  }

  // Feeds text into a flow collection ([...] or {...}). Returns true once it is closed.
  function feedFlow(state, s) {
    for (let i = 0; i < s.length; i++) {
      const ch = s[i];
      if (state.q) {
        if (state.q === '"' && ch === "\\") { i++; continue; }
        if (ch === state.q) {
          if (state.q === "'" && s[i + 1] === "'") { i++; continue; }
          state.q = null;
        }
        continue;
      }
      if (ch === '"' || ch === "'") state.q = ch;
      else if (ch === "#" && (i === 0 || /\s/.test(s[i - 1]))) { state.text += s.slice(0, i) + "\n"; return false; }
      else if (ch === "[" || ch === "{") state.stack.push(ch);
      else if (ch === "]" || ch === "}") {
        const open = state.stack.pop();
        if (open !== (ch === "]" ? "[" : "{")) {
          err(`mismatched '${ch}' in ${open ? `'${open}...' collection` : "value"}`);
          state.broken = true;
          return true;
        }
        if (state.stack.length === 0) {
          state.text += s.slice(0, i + 1);
          const rest = s.slice(i + 1).trim();
          if (rest && !rest.startsWith("#")) {
            err(`value starts with '${state.text.trim()[0]}' so YAML reads it as a list/object, but text follows the closing '${ch}' ("${rest}") — wrap the whole value in quotes`);
            state.broken = true;
          }
          return true;
        }
      }
    }
    state.text += s + "\n";
    return false;
  }

  function finishFlow(state) {
    if (state.broken) return;
    const stripped = state.text.replace(/"(?:\\.|[^"\\])*"|'(?:''|[^'])*'/g, '""');
    if (/\[\[/.test(stripped)) {
      warn("unquoted [[wikilink]] is read by YAML as a nested list, not a link — wrap it in quotes: \"[[Note]]\"");
    }
    if (/\{\{/.test(stripped)) {
      warn("'{{...}}' is read by YAML as a nested object (unrendered template placeholder?) — wrap it in quotes");
    }
    if (state.prop && !state.prop.kind) {
      const isSeq = state.text.trim()[0] === "[";
      state.prop.kind = isSeq ? "list" : "map";
      if (isSeq && state.startLine === state.endLine) state.prop.items = splitFlowItems(state.text);
    }
  }

  // Checks one value (the text after "key:" or "- "). ownerIndent is the indent of the key/dash.
  function checkValue(s, ownerIndent, prop) {
    if (s === "") return { kind: "empty" };
    if (s[0] === "#") {
      warn(`value starts with '#', so YAML reads it as a comment and the value is empty — quote it ("${s}") or drop the '#'`);
      return { kind: "empty" };
    }
    let m;
    while ((m = /^&([^\s,[\]{}]+)\s*/.exec(s))) { anchors.add(m[1]); s = s.slice(m[0].length); }
    if ((m = /^!(\S*)\s*/.exec(s))) {
      if (!/^!(str|int|float|bool|null|seq|map|timestamp|binary)$/.test(m[1])) {
        warn(`value starts with '!', which YAML reads as a type tag ('!${m[1]}') — wrap the value in quotes if the '!' is meant literally`);
      }
      s = s.slice(m[0].length);
    }
    if (s === "") return { kind: "empty" };

    const c0 = s[0];
    if (c0 === "*") {
      const name = /^\*([^\s,[\]{}]+)/.exec(s)?.[1];
      if (!name || !anchors.has(name)) {
        err(`value starts with '*', which YAML reads as a reference to an anchor${name ? ` '&${name}'` : ""} that doesn't exist — wrap the value in quotes`);
      }
      lastPlain = { indent: ownerIndent, closed: true };
      return { kind: "scalar", quoted: false, value: s };
    }
    if (c0 === "|" || c0 === ">") {
      if (!/^[|>]([1-9][+-]?|[+-][1-9]?)?\s*(#.*)?$/.test(s)) {
        err(`value starts with '${c0}', which YAML reads as a multi-line text marker, but it is followed by text — wrap the value in quotes`);
        return { kind: "scalar", quoted: false, value: s };
      }
      mode = { type: "block", indent: ownerIndent };
      return { kind: "scalar", quoted: false, value: null };
    }
    if (c0 === '"' || c0 === "'") {
      const end = findQuoteEnd(s, 1, c0);
      if (end < 0) {
        if (c0 === '"') checkEscapes(s.slice(1));
        mode = { type: "quote", q: c0, line: ln };
        return { kind: "scalar", quoted: true, value: null };
      }
      if (c0 === '"') checkEscapes(s.slice(1, end));
      const rest = s.slice(end + 1);
      if (rest.trim() && !/^\s+#/.test(rest)) {
        err(`unexpected text after the closing ${c0} ("${rest.trim()}") — quote the whole value, or use the other quote style if it contains ${c0}`);
      }
      return { kind: "scalar", quoted: true, value: unquote(s.slice(0, end + 1)) };
    }
    if (c0 === "[" || c0 === "{") {
      const state = { stack: [], q: null, text: "", prop, startLine: ln, endLine: ln };
      if (feedFlow(state, s)) finishFlow(state);
      else mode = { type: "flow", state, line: ln };
      return { kind: "flow" };
    }
    if (/^-(\s|$)/.test(s)) {
      err("a list can't start on the same line as its property — put each '- item' on its own line below it");
      return { kind: "scalar", quoted: false, value: s };
    }
    if (/^[?:](\s|$)/.test(s)) {
      err(`unexpected '${c0}' at the start of the value — wrap the value in quotes`);
      return { kind: "scalar", quoted: false, value: s };
    }
    if ("@`%,]}".includes(c0)) {
      err(`a value can't start with '${c0}' (it is reserved in YAML) — wrap the value in quotes`);
      return { kind: "scalar", quoted: false, value: s };
    }

    let text = s;
    const hash = s.search(/[ \t]#/);
    if (hash >= 0) {
      warn(`everything after ' #' is treated as a comment and dropped ("${s.slice(hash).trim()}") — wrap the value in quotes to keep it`);
      text = s.slice(0, hash).trimEnd();
    }
    if (/:[ \t]/.test(text)) err("value contains ': ', which YAML rejects (\"mapping values are not allowed here\") — wrap the value in quotes");
    else if (text.endsWith(":")) err("value ends with ':', which YAML reads as the start of a nested property — wrap the value in quotes");
    lastPlain = { indent: ownerIndent, closed: hash >= 0 };
    return isNullWord(text) ? { kind: "null" } : { kind: "scalar", quoted: false, value: text };
  }

  function pushContext(kind, indent, from, compact = false) {
    const direct = !!from.rootProp;
    const prop = from.rootProp ?? from.prop ?? null;
    if (direct && !prop.kind) prop.kind = kind === "seq" ? "list" : "map";
    stack.push({ kind, indent, keys: new Map(), root: false, compact, prop, direct });
  }

  function handleMapEntry(ind, c, ctx) {
    const kv = splitMapping(c);
    if (!kv) {
      if (/^[^"'[{\s][^\s:]*:\S/.test(c)) err("missing space after ':' — YAML reads this whole line as text, not a property");
      else err(`this line is not a 'key: value' property ("${c.length > 60 ? c.slice(0, 57) + "..." : c}")`);
      return;
    }
    const { key, value } = kv;
    if (key === "") err("property has an empty name");
    if (key.startsWith("? ")) warn("complex ('? ') keys are not supported by Obsidian properties");

    if (ctx.keys.has(key)) {
      err(`duplicate property '${key}' (first defined on line ${ctx.keys.get(key)})${ctx.root ? " — Obsidian won't load any properties for this note" : ""}`);
    } else {
      if (ctx.root) {
        const lower = key.toLowerCase();
        const other = [...ctx.keys.keys()].find((k) => k.toLowerCase() === lower);
        if (other) warn(`property '${key}' differs only in case from '${other}' (line ${ctx.keys.get(other)}); Obsidian treats property names case-insensitively, so these clash`);
      }
      ctx.keys.set(key, ln);
    }

    let rootProp = null;
    if (ctx.root) {
      rootProp = { key, line: ln, kind: null, value: null, quoted: false, items: [] };
      props.push(rootProp);
    }
    const v = checkValue(value, ind, rootProp);
    if (v.kind === "empty") {
      pending = { indent: ind, parentKind: "map", rootProp, prop: ctx.prop };
    } else if (rootProp && v.kind !== "flow") {
      Object.assign(rootProp, { kind: v.kind, value: v.value ?? null, quoted: !!v.quoted });
    }
  }

  function handleSeqItem(ind, c, ctx) {
    const rest = c.replace(/^-[ \t]*/, "");
    const offset = c.length - rest.length;
    if (rest === "" || rest.startsWith("#")) {
      if (ctx.direct) ctx.prop.items.push({ kind: "null", line: ln });
      pending = { indent: ind, parentKind: "seq", prop: ctx.prop };
      return;
    }
    if (isSeqItem(rest) || splitMapping(rest)) {
      if (ctx.direct) ctx.prop.items.push({ kind: "complex", line: ln });
      pending = { indent: ind, parentKind: "seq", prop: ctx.prop };
      processLine(ind + offset, rest);
      return;
    }
    const v = checkValue(rest, ind, null);
    if (ctx.direct) ctx.prop.items.push({ ...v, kind: v.kind === "flow" ? "complex" : v.kind === "empty" ? "null" : v.kind, line: ln });
  }

  function processLine(ind, c) {
    if (pending) {
      const p = pending;
      pending = null;
      if (ind > p.indent) pushContext(isSeqItem(c) ? "seq" : "map", ind, p);
      else if (ind === p.indent && isSeqItem(c) && p.parentKind === "map") pushContext("seq", ind, p, true);
    } else if (lastPlain && ind > lastPlain.indent) {
      // continuation of a multi-line plain value
      const hash = c.search(/[ \t]#/);
      const text = hash >= 0 ? c.slice(0, hash) : c;
      if (lastPlain.closed) err("indented line after a value that ended in a comment or alias — YAML can't continue the value here; fix the indentation");
      else if (/:([ \t]|$)/.test(text)) err(`this line is indented under a property that already has a value — YAML rejects it ("mapping values are not allowed here"); fix the indentation`);
      else if (isSeqItem(c)) warn("this looks like a list item, but the property above already has a value on its own line, so YAML joins it onto that text");
      if (hash >= 0) lastPlain.closed = true;
      return;
    }
    lastPlain = null;

    while (stack.length && (top().indent > ind || (top().compact && top().indent === ind && !isSeqItem(c)))) stack.pop();
    if (!stack.length && rootKeys.size) {
      err(`bad indentation (${ind} space${ind === 1 ? "" : "s"}) — this line is to the left of the properties above it`);
      stack.push({ kind: "map", indent: ind, keys: rootKeys, root: true, prop: null });
      return;
    }
    if (!stack.length) {
      if (ind > 0) warn("frontmatter content is indented; properties should start at the beginning of the line");
      if (isSeqItem(c)) err("frontmatter must be a set of 'key: value' properties, not a list");
      stack.push({ kind: isSeqItem(c) ? "seq" : "map", indent: ind, keys: rootKeys, root: true, prop: null });
    }
    const ctx = top();
    if (ctx.indent !== ind) {
      err(`bad indentation (${ind} space${ind === 1 ? "" : "s"}) — this line doesn't line up with the lines above it`);
      return;
    }
    if (ctx.kind === "seq") {
      if (!isSeqItem(c)) { err("expected a '- ' list item at this indentation"); return; }
      handleSeqItem(ind, c, ctx);
    } else {
      if (isSeqItem(c)) {
        err(ctx.root ? "list item without a property to belong to — the property above already has a value (or the list needs indenting)"
          : "list item where a 'key: value' was expected");
        return;
      }
      handleMapEntry(ind, c, ctx);
    }
  }

  for (let i = 0; i < body.length; i++) {
    const raw = body[i];
    ln = startLine + i;

    if (mode?.type === "block") {
      const lead = raw.match(/^ */)[0].length;
      if (raw.trim() === "") continue;
      // the first content line fixes the block's indentation; later lines must keep it
      if (mode.content === undefined && lead > mode.indent) { mode.content = lead; continue; }
      if (mode.content !== undefined && lead >= mode.content) continue;
      mode = null;
    }
    if (mode?.type === "quote") {
      const end = findQuoteEnd(raw, 0, mode.q);
      if (mode.q === '"') checkEscapes(end < 0 ? raw : raw.slice(0, end));
      if (end >= 0) {
        const rest = raw.slice(end + 1);
        if (rest.trim() && !/^\s+#/.test(rest)) err(`unexpected text after the closing ${mode.q} ("${rest.trim()}")`);
        mode = null;
      }
      continue;
    }
    if (mode?.type === "flow") {
      mode.state.endLine = ln;
      if (feedFlow(mode.state, raw)) { finishFlow(mode.state); mode = null; }
      continue;
    }
    if (raw.trim() === "") continue;

    const ws = raw.match(/^\s*/)[0];
    if (/[^ ]/.test(ws)) {
      err(ws.includes("\t")
        ? "indented with a tab — YAML only allows spaces for indentation"
        : "indented with a non-breaking or other unusual space character — replace it with normal spaces");
      lastPlain = null;
      continue;
    }
    const content = raw.slice(ws.length);
    if (content.startsWith("#")) continue;
    if (/^(---|\.\.\.)(\s|$)/.test(content) && ws === "") { err("document marker inside frontmatter"); continue; }
    processLine(ws.length, content);
  }

  ln = mode?.line ?? ln;
  if (mode?.type === "quote") err(`quoted value opened with ${mode.q} is never closed`);
  if (mode?.type === "flow") err(`'${mode.state.stack[0]}' opened here is never closed`);

  return props;
}

// ---------------------------------------------------------------------------
// Obsidian property rules

const LIST_PROPS = new Set(["tags", "aliases", "cssclasses"]);
const DEPRECATED = { tag: "tags", alias: "aliases", cssclass: "cssclasses" };
const NUMBER_RE = /^[-+]?(\d[\d_]*(\.\d*)?|\.\d+)([eE][-+]?\d+)?$|^0x[0-9a-fA-F]+$|^0o[0-7]+$|^[-+]?\.(inf|Inf|INF)$|^\.(nan|NaN|NAN)$/;
const BOOL_RE = /^(true|True|TRUE|false|False|FALSE)$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})(?:[Tt ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*(?:Z|[+-]\d{2}(?::?\d{2})?))?)?$/;

function validDate(y, m, d) {
  const dt = new Date(Date.UTC(+y, +m - 1, +d));
  return dt.getUTCFullYear() === +y && dt.getUTCMonth() === +m - 1 && dt.getUTCDate() === +d;
}

function checkTag(tag, line, report) {
  const t = tag.replace(/^#/, "");
  if (t === "") return report(line, "warning", "empty tag");
  if (/\s/.test(t)) return report(line, "warning", `tag '${t}' contains a space — Obsidian tags can't have spaces (use '-', '_' or '/' instead)`);
  if (!/^[\p{L}\p{N}\p{M}_\-/]+$/u.test(t)) return report(line, "warning", `tag '${t}' contains characters Obsidian doesn't allow in tags (only letters, numbers, '_', '-' and '/')`);
  if (/^[\d/]+$/.test(t)) return report(line, "warning", `tag '${t}' is purely numeric — Obsidian tags need at least one non-numeric character`);
}

function checkProperties(props, config, report) {
  for (const p of props) {
    const lower = p.key.toLowerCase();
    if (DEPRECATED[lower]) report(p.line, "warning", `'${p.key}' is deprecated since Obsidian 1.4 — rename it to '${DEPRECATED[lower]}' (as a list)`);
    if (p.kind === "map") report(p.line, "info", `'${p.key}' holds a nested object, which the Obsidian properties panel can't display or edit`);

    const builtin = LIST_PROPS.has(lower) ? lower : null;
    const type = config.typeMap.get(lower) ?? builtin;
    if (!type || p.kind === null || p.kind === "null" || /<%|\{\{/.test(p.value ?? "")) {
      // value-less properties are fine
    } else if (["multitext", "tags", "aliases", "cssclasses"].includes(type)) {
      if (p.kind === "scalar") report(p.line, "warning", `'${p.key}' should be a list (one '- item' per line), not a single value`);
    } else if (p.kind === "list") {
      if (["text", "number", "checkbox", "date", "datetime"].includes(type)) {
        report(p.line, "warning", `'${p.key}' is a ${type} property but holds a list — Obsidian will show a type mismatch`);
      }
    } else if (p.kind === "scalar" && p.value !== null) {
      const v = p.value;
      const mismatch = (what) => report(p.line, "warning", `'${p.key}' is a ${type} property but ${JSON.stringify(v)} is ${what} — Obsidian will show a type mismatch`);
      if (type === "number" && (p.quoted || !NUMBER_RE.test(v))) mismatch(p.quoted && NUMBER_RE.test(v) ? "quoted (so it's text)" : "not a number");
      else if (type === "checkbox" && (p.quoted || !BOOL_RE.test(v))) mismatch("not true/false");
      else if (type === "date") {
        const m = DATE_RE.exec(v);
        if (!m) mismatch("not a YYYY-MM-DD date");
        else if (!validDate(m[1], m[2], m[3])) mismatch("not a real calendar date");
      } else if (type === "datetime") {
        const m = DATETIME_RE.exec(v);
        if (!m) mismatch("not a YYYY-MM-DDTHH:mm date-time");
        else if (!validDate(m[1], m[2], m[3]) || +(m[4] ?? 0) > 23 || +(m[5] ?? 0) > 59 || +(m[6] ?? 0) > 59) mismatch("not a real date-time");
      }
    }

    if (lower === "tags" || lower === "tag") {
      if (p.kind === "scalar" && p.value) p.value.split(/[,\s]+/).filter(Boolean).forEach((t) => checkTag(t, p.line, report));
      for (const item of p.items) {
        if (item.kind === "scalar" && item.value !== null) checkTag(item.value, item.line ?? p.line, report);
        else if (item.kind === "null") report(item.line ?? p.line, "warning", "empty tag in list (an unquoted '#tag' is a YAML comment — drop the '#')");
        else if (item.kind === "complex") report(item.line ?? p.line, "warning", "tag list contains a nested list/object instead of a tag");
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Per-file validation

function validateFile(file, config, inTemplates) {
  const issues = [];
  const report = (line, level, message) => issues.push({ line, level, message });
  let text;
  try { text = fs.readFileSync(file, "utf8"); } catch (e) { report(0, "error", `could not read file: ${e.message}`); return { issues, hasFrontmatter: false }; }

  const fm = extractFrontmatter(text, report);
  if (!fm) return { issues, hasFrontmatter: false };
  if (fm.body.every((l) => l.trim() === "" || l.trim().startsWith("#"))) {
    report(1, "info", "frontmatter is empty");
    return { issues, hasFrontmatter: true };
  }

  const props = checkYaml(fm.body, fm.startLine, report);
  checkProperties(props, config, report);

  if (!inTemplates) {
    fm.body.forEach((l, i) => {
      if (/<%[\s\S]*%>/.test(l)) report(fm.startLine + i, "warning", "unrendered Templater tag '<% ... %>' in a note's properties");
      else if (/\{\{\s*(date|time|title)\b[^}]*\}\}/.test(l)) report(fm.startLine + i, "warning", "unrendered template placeholder '{{...}}' in a note's properties");
    });
  }

  // Safety net: if the checks above found no errors, see whether a full YAML parser
  // (when installed) disagrees.
  if (YAML && !issues.some((x) => x.level === "error")) {
    const doc = YAML.parseDocument(fm.raw, { uniqueKeys: true, prettyErrors: false, strict: true });
    for (const e of doc.errors) {
      const line = fm.raw.slice(0, e.pos?.[0] ?? 0).split("\n").length + fm.startLine - 1;
      report(line, "error", `YAML parser: ${e.message.split("\n")[0]}`);
    }
  }

  issues.sort((a, b) => a.line - b.line);
  return { issues, hasFrontmatter: true };
}

// ---------------------------------------------------------------------------
// Main

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const targets = opts.paths.length ? opts.paths : [path.join(__dirname, "..")];

  let vault = null;
  const files = [];
  for (const t of targets) {
    if (!fs.existsSync(t)) { console.error(`Not found: ${t}`); process.exit(2); }
    const stat = fs.statSync(t);
    vault ??= findVaultRoot(stat.isDirectory() ? t : path.dirname(t), opts.configDir) ?? path.resolve(stat.isDirectory() ? t : path.dirname(t));
    if (stat.isDirectory()) walk(t, files);
    else files.push(t);
  }

  const config = loadVaultConfig(vault, opts.configDir);
  const rel = (f) => path.relative(vault, path.resolve(f)).split(path.sep).join("/");
  const ignored = (r) => opts.ignore.some((p) => r === p.replace(/\/+$/, "") || r.startsWith(p.replace(/\/+$/, "") + "/"));
  const inTemplates = (r) => config.templateFolders.some((t) => r.startsWith(t + "/"));

  const shown = (lvl) => lvl === "error" || (lvl === "warning" && !opts.errorsOnly) || (lvl === "info" && opts.verbose && !opts.errorsOnly);
  const results = [];
  let checked = 0, withFm = 0, skippedTemplates = 0;
  const totals = { error: 0, warning: 0, info: 0 };

  for (const f of [...new Set(files.map((f) => path.resolve(f)))].sort()) {
    const r = rel(f);
    if (ignored(r)) continue;
    const isTemplate = inTemplates(r);
    if (isTemplate && !opts.includeTemplates && opts.paths.every((p) => fs.statSync(p).isDirectory())) { skippedTemplates++; continue; }
    checked++;
    const { issues, hasFrontmatter } = validateFile(f, config, isTemplate);
    if (hasFrontmatter) withFm++;
    const visible = issues.filter((x) => shown(x.level));
    visible.forEach((x) => totals[x.level]++);
    if (visible.length) results.push({ file: r, issues: visible });
  }

  if (opts.json) {
    console.log(JSON.stringify({ vault, checked, withFrontmatter: withFm, totals, files: results }, null, 2));
  } else {
    const tty = process.stdout.isTTY;
    const col = (code, s) => (tty ? `\x1b[${code}m${s}\x1b[0m` : s);
    const label = { error: col("31", "error  "), warning: col("33", "warning"), info: col("36", "info   ") };
    for (const { file, issues } of results) {
      console.log(col("1", file));
      for (const x of issues) console.log(`  ${col("2", `line ${String(x.line).padEnd(4)}`)} ${label[x.level]}  ${x.message}`);
      console.log();
    }
    const parts = [`${totals.error} error${totals.error === 1 ? "" : "s"}`];
    if (!opts.errorsOnly) parts.push(`${totals.warning} warning${totals.warning === 1 ? "" : "s"}`);
    if (opts.verbose && !opts.errorsOnly) parts.push(`${totals.info} info`);
    console.log(`Checked ${checked} note${checked === 1 ? "" : "s"} (${withFm} with frontmatter): ${parts.join(", ")} in ${results.length} file${results.length === 1 ? "" : "s"}.`);
    if (skippedTemplates) console.log(col("2", `Skipped ${skippedTemplates} template file(s) in ${config.templateFolders.join(", ")} (use --include-templates to check them).`));
    if (!YAML) console.log(col("2", "Tip: `npm install -g yaml` (with NODE_PATH set) adds a full YAML parser as a second check."));
  }

  process.exit(totals.error || (opts.strict && totals.warning) ? 1 : 0);
}

if (require.main === module) main();

module.exports = { validateFile, checkYaml, extractFrontmatter, splitMapping, splitFlowItems, findQuoteEnd, unquote, findVaultRoot, walk };
