// vaultStats.js
// Displays total page, word, and character counts for the whole vault.
// Updates itself when notes change.
//
// Usage (in a js-engine block):
//   const script = "Scripts/vaultStats.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//
// Performance notes for large vaults:
//   • Per-file results are cached by (mtime, size) in Scripts/vaultStats.cache.json,
//     so after the first run only new/modified files are read from disk.
//   • Files are read in parallel batches via cachedRead (Obsidian's in-memory cache).
//   • Words/characters are counted in a single char-code pass — no regex .match()
//     arrays allocated per file.
//   • Word rules match wordCalendar.js: frontmatter and fenced code blocks are ignored.

const SCRIPT = "vaultStats";

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });

const CACHE_PATH = "Scripts/vaultStats.cache.json";

// ── cache ────────────────────────────────────────────────────────────────
// path → [mtime, size, words, chars, charsNoSpaces]
// Read from disk once per block; kept in memory across redraws. Saved after the
// first draw (if anything changed) and again when the block closes.

let cache = null, dirty = false;

async function loadCache() {
  // A missing or corrupt cache just means every file is re-read.
  if (await app.vault.adapter.exists(CACHE_PATH)) {
    try {
      const parsed = JSON.parse(await app.vault.adapter.read(CACHE_PATH));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      console.warn(`[${SCRIPT}] ignoring cache with unexpected shape`);
    } catch (err) {
      console.warn(`[${SCRIPT}] could not read ${CACHE_PATH}; rebuilding it`, err);
    }
  }
  return {};
}

async function saveCache() {
  if (!dirty) return;
  dirty = false;
  // Not fatal: the stats are still correct, the next run is just slower.
  try { await app.vault.adapter.write(CACHE_PATH, JSON.stringify(cache)); }
  catch (err) { console.warn(`[${SCRIPT}] could not save ${CACHE_PATH}`, err); }
}

async function draw() {
  container.empty();
  try {

  const BATCH_SIZE = 64;
  const t0 = performance.now();

  // ── counting ─────────────────────────────────────────────────────────────

  function isSpace(c) {
    return c <= 32 || c === 160 || c === 0x85 || c === 0x1680 ||
      (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 ||
      c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
  }

  function stripBody(text) {
    // Frontmatter (only at the very start of the file)
    if (text.startsWith("---\n") || text.startsWith("---\r\n")) {
      const end = text.search(/\r?\n---(\r?\n|$)/);
      if (end > 0) {
        const after = text.indexOf("\n", end + 4);
        text = after === -1 ? "" : text.slice(after + 1);
      }
    }
    // Fenced code blocks (skip the regex entirely when there are none)
    if (text.includes("```")) text = text.replace(/```[\s\S]*?```/g, "");
    return text;
  }

  // Returns [words, characters, charactersNoSpaces]
  function count(text) {
    const body = stripBody(text);
    let words = 0, nonSpace = 0, inWord = false;
    for (let i = 0, n = body.length; i < n; i++) {
      if (isSpace(body.charCodeAt(i))) {
        inWord = false;
      } else {
        nonSpace++;
        if (!inWord) { words++; inWord = true; }
      }
    }
    return [words, body.length, nonSpace];
  }

  cache ??= await loadCache();
  const validEntry = (e) => Array.isArray(e) && e.length === 5 && e.every(Number.isFinite);

  const files = app.vault.getMarkdownFiles();
  const nextCache = {};
  const stale = [];

  for (const f of files) {
    const hit = cache[f.path];
    if (validEntry(hit) && hit[0] === f.stat.mtime && hit[1] === f.stat.size) nextCache[f.path] = hit;
    else stale.push(f);
  }

  const unreadable = [];
  for (let i = 0; i < stale.length; i += BATCH_SIZE) {
    await Promise.all(stale.slice(i, i + BATCH_SIZE).map(async (f) => {
      try {
        const [w, c, cn] = count(await app.vault.cachedRead(f));
        nextCache[f.path] = [f.stat.mtime, f.stat.size, w, c, cn];
      } catch (err) {
        unreadable.push({ path: f.path, reason: err?.message ?? String(err) });
      }
    }));
  }
  if (unreadable.length) console.warn(`[${SCRIPT}] ${unreadable.length} file(s) could not be read`, unreadable);

  // Persist only when something changed (new, modified, or deleted files)
  if (stale.length > 0 || Object.keys(cache).length !== Object.keys(nextCache).length) dirty = true;
  cache = nextCache;

  // ── totals ───────────────────────────────────────────────────────────────

  let words = 0, chars = 0, charsNoSpaces = 0;
  for (const path in nextCache) {
    const e = nextCache[path];
    words += e[2]; chars += e[3]; charsNoSpaces += e[4];
  }
  const pages = files.length;
  const ms = Math.round(performance.now() - t0);

  // ── render ───────────────────────────────────────────────────────────────

  const fmt = (n) => n.toLocaleString();
  const escapeHtml = (v) => String(v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const stat = (label, value) => `
    <div style="flex:1;min-width:110px;padding:10px 14px;border-radius:6px;
                background:var(--background-secondary);
                border:1px solid var(--background-modifier-border);">
      <div style="font-size:11px;color:var(--text-muted);text-transform:uppercase;letter-spacing:.05em;">${label}</div>
      <div style="font-size:22px;font-weight:600;color:var(--text-normal);font-variant-numeric:tabular-nums;">${value}</div>
    </div>`;

  container.innerHTML = `
    <div style="font-family:var(--font-interface);">
      <div style="display:flex;flex-wrap:wrap;gap:8px;">
        ${stat("Pages", fmt(pages))}
        ${stat("Words", fmt(words))}
        ${stat("Characters", fmt(chars))}
      </div>
      <div style="margin-top:6px;font-size:11px;color:var(--text-faint);">
        ${fmt(stale.length)} of ${fmt(pages)} files re-read · ${ms} ms
      </div>
      ${unreadable.length ? `
      <div style="margin-top:4px;font-size:11px;color:var(--text-warning, var(--text-muted));cursor:help;"
           title="${escapeHtml(unreadable.slice(0, 20).map(u => `${u.path}: ${u.reason}`).join("\n"))}">
        ⚠ ${fmt(unreadable.length)} file${unreadable.length === 1 ? "" : "s"} couldn't be read and aren't counted (details in the developer console)
      </div>` : ""}
    </div>`;

  } catch (err) {
    showError(err);
  }
}

await draw();
await saveCache();
component.register(() => { saveCache(); });
refreshOnChange(draw, (path) => path.endsWith(".md"));
