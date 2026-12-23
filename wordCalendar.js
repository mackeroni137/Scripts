// wordCalendar.js
// Month and year calendar of notes. Color = words written that day, on a
// gradient from 0 to "max words". Month view: one dot per note.
// Year view: twelve mini months, colored by words.
// Click the year in the month title to see the whole year; click a month name in
// the year view to go back to that month.
// Settings are persisted to Scripts/wordCalendar.settings.json.
//
// Each note is placed on the day given by its `Date` property. Notes without a
// `Date` property fall back to their created date: a `created` property if the
// note has one, otherwise the file's creation time. Notes in the templates
// folder are left out, as are notes with any of the tags listed under
// "Exclude tags" in the settings (excluding #a also excludes #a/b).
// Notes are listed by their `title` property when they have one, otherwise by
// file name.
//
// The calendar updates itself 2.5 s after notes change, staying on the month or
// year being shown. Word counts are cached in memory per file (until the file
// changes), so updates don't re-read every note.
//
// Usage (in a js-engine block):
//   const script = "Scripts/wordCalendar.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//
// Use "Scripts/wordCalendarMonth.js" for the month view only, or
// "Scripts/wordCalendarYear.js" for the year view only. Or lock the view yourself
// by passing it to this script:
//   ... executeFile(script, { component, container, context: ctx, contextOverrides: { wcalView: "year" } }) ...
//
// Hide the settings panel (for this call site only) by passing wcalSettings: false.
// Settings still come from the settings file; they just can't be changed here:
//   ... contextOverrides: { wcalSettings: false } ...
// This also works when calling wordCalendarMonth.js / wordCalendarYear.js.

await (async () => {

  const SCRIPT = "wordCalendar";
  const { Notice, getAllTags, moment } = obsidian;

  const kit = await engine.importJs("Scripts/lib/blockKit.js");
  const { showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });
  const { prop } = kit;

  // ── error reporting ──────────────────────────────────────────────────────

  // Runs an event handler and reports failures instead of leaving an unhandled rejection.
  const guarded = (context, fn) => async (...args) => {
    try { await fn(...args); }
    catch (err) {
      console.error(`[${SCRIPT}] ${context}`, err);
      new Notice(`${SCRIPT}: ${context} failed: ${err?.message ?? err}`);
    }
  };

  try {

    // ── constants ────────────────────────────────────────────────────────────

    const SETTINGS_PATH = "Scripts/wordCalendar.settings.json";

    // Set by wordCalendarMonth.js / wordCalendarYear.js (or by the calling block)
    // through contextOverrides, to show only one view. null = both views, switchable.
    const LOCKED_VIEW = context.wcalView === "month" || context.wcalView === "year" ? context.wcalView : null;

    // Set through contextOverrides ({ wcalSettings: false }) to hide the settings panel
    // at this call site. Shown by default.
    const SHOW_SETTINGS = context.wcalSettings !== false;

    const GRADIENTS = {
      blue: ["#1a5276", "#1f618d", "#2980b9", "#5dade2", "#aed6f1"],
      green: ["#1e8449", "#27ae60", "#2ecc71", "#82e0aa", "#a9dfbf"],
      purple: ["#6c3483", "#8e44ad", "#a569bd", "#c39bd3", "#e8daef"],
      red: ["#922b21", "#c0392b", "#e74c3c", "#f1948a", "#fadbd8"],
      orange: ["#935116", "#ca6f1e", "#e67e22", "#f0b27a", "#fdebd0"],
    };

    const GRADIENT_LABELS = {
      blue: "Blue", green: "Green", purple: "Purple", red: "Red", orange: "Orange",
    };

    // ── settings ─────────────────────────────────────────────────────────────

    const DEFAULT_SETTINGS = { maxDots: 5, maxWords: 1250, colorGradient: "blue", view: "month", excludeTags: [] };
    let settings = { ...DEFAULT_SETTINGS };

    // "#Daily" → "daily". Obsidian tags are case-insensitive.
    const normTag = (t) => String(t).trim().replace(/^#+/, "").toLowerCase();

    // Keep only valid values so a hand-edited settings file can't break rendering
    // (e.g. a non-numeric maxDots would make Array(NaN) throw). Invalid values
    // fall back to `base`.
    function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
      const out = { ...base };
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
      const maxDots = Number(raw.maxDots);
      if (Number.isInteger(maxDots) && maxDots >= 1 && maxDots <= 10) out.maxDots = maxDots;
      // Older settings stored a per-step size (wordsPerDot) across 5 steps;
      // carry it over as the same top of the scale.
      const maxWords = Number(raw.maxWords ?? (raw.wordsPerDot != null ? Number(raw.wordsPerDot) * 5 : undefined));
      if (Number.isFinite(maxWords) && maxWords >= 10) out.maxWords = Math.round(maxWords);
      if (Object.hasOwn(GRADIENTS, raw.colorGradient)) out.colorGradient = raw.colorGradient;
      if (raw.view === "month" || raw.view === "year") out.view = raw.view;
      if (raw.excludeTags != null) {
        const list = Array.isArray(raw.excludeTags) ? raw.excludeTags : String(raw.excludeTags).split(/[\s,]+/);
        out.excludeTags = [...new Set(list.map(normTag).filter(Boolean))];
      }
      return out;
    }

    if (await app.vault.adapter.exists(SETTINGS_PATH)) {
      try {
        settings = sanitizeSettings(JSON.parse(await app.vault.adapter.read(SETTINGS_PATH)));
      } catch (err) {
        console.warn(`[${SCRIPT}] could not read ${SETTINGS_PATH}; using defaults`, err);
        new Notice(`${SCRIPT}: settings file is unreadable, using defaults. Changing a setting will overwrite it.`);
      }
    }

    async function saveSettings() {
      try {
        await app.vault.adapter.write(SETTINGS_PATH, JSON.stringify(settings, null, 2));
      } catch (err) {
        console.error(`[${SCRIPT}] could not save ${SETTINGS_PATH}`, err);
        new Notice(`${SCRIPT}: could not save settings (${err?.message ?? err}). The change applies until reload.`);
      }
    }

    const currentView = () => LOCKED_VIEW ?? settings.view;

    // ── helpers ───────────────────────────────────────────────────────────────

    const pad2 = (n) => String(n).padStart(2, "0");
    const ymd = (y, m, d) => `${y}-${pad2(m)}-${pad2(d)}`;
    const localYmd = (d) => ymd(d.getFullYear(), d.getMonth() + 1, d.getDate());

    // "2026-12-01", "2026-12-01T09:30" or a Date → "2026-12-01"; anything else → null.
    function toDateStr(val) {
      if (!val) return null;
      try {
        const s = val instanceof Date ? localYmd(val) : String(val).trim().slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
      } catch { return null; }
    }

    // Months are { year, month } with month 1–12. Month names come from moment,
    // so they follow Obsidian's language setting.
    const monthOf = (year, month) => {
      const d = new Date(year, month - 1, 1);
      return { year: d.getFullYear(), month: d.getMonth() + 1 };
    };
    const thisMonth = () => { const d = new Date(); return monthOf(d.getFullYear(), d.getMonth() + 1); };
    const addMonths = (m, n) => monthOf(m.year, m.month + n);
    const daysInMonth = (m) => new Date(m.year, m.month, 0).getDate();
    const monthName = (m) => moment([m.year, m.month - 1, 1]).format("MMMM");

    // All tags of a note (properties and body), with parent tags added:
    // #a/b also gives #a, so excluding #a covers #a/b.
    function tagsOf(cache) {
      const out = new Set();
      for (const tag of (cache ? getAllTags(cache) : null) ?? []) {
        const parts = normTag(tag).split("/");
        for (let i = 1; i <= parts.length; i++) out.add(parts.slice(0, i).join("/"));
      }
      return out;
    }

    const escapeHtml = (v) => String(v)
      .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

    // Templates folder (core Templates or Templater), so unrendered templates
    // don't show up on the day they were created.
    const templateFolder = (
      app.internalPlugins?.plugins?.["templates"]?.instance?.options?.folder ||
      app.plugins?.plugins?.["templater-obsidian"]?.settings?.templates_folder ||
      ""
    ).replace(/^\/+|\/+$/g, "");

    const inTemplateFolder = (path) =>
      templateFolder !== "" && (path === templateFolder || path.startsWith(templateFolder + "/"));

    // Which day a note belongs on (YYYY-MM-DD): its Date property, otherwise its
    // created date. null if it has a Date property that isn't a date, or no usable date.
    function resolveDate(file, fm) {
      const date = prop(fm, "Date");
      if (date != null) return toDateStr(date);
      return toDateStr(prop(fm, "created"))
        ?? (file.stat?.ctime ? localYmd(new Date(file.stat.ctime)) : null);
    }

    // Name shown for a note: its `title` property if it has a usable one, else the file name.
    // (A title can come out of the properties as a number or date, so those are turned back into text.)
    function displayName(file, fm) {
      const t = prop(fm, "title");
      let s = null;
      if (typeof t === "string") s = t;
      else if (typeof t === "number") s = String(t);
      else if (t instanceof Date) s = localYmd(t);
      s = s?.trim();
      return s || file.basename;
    }

    function countWords(content) {
      return (content
        .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
        .replace(/```[\s\S]*?```/g, "")
        .match(/\S+/g) ?? []
      ).length;
    }

    // Color for a fraction 0–1 along the chosen gradient (blends between its stops).
    const hexToRgb = (h) => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
    const rgbToHex = (rgb) => "#" + rgb.map(v => Math.round(v).toString(16).padStart(2, "0")).join("");

    function currentGradient() {
      return GRADIENTS[settings.colorGradient] ?? GRADIENTS.blue;
    }

    function colorAt(t) {
      const g = currentGradient();
      const x = Math.min(Math.max(t, 0), 1) * (g.length - 1);
      const i = Math.min(Math.floor(x), g.length - 2);
      const a = hexToRgb(g[i]), b = hexToRgb(g[i + 1]);
      return rgbToHex(a.map((v, k) => v + (b[k] - v) * (x - i)));
    }

    // Days with notes: color by words, 0 → start of the gradient, maxWords or more → end.
    // Days without notes: faint.
    function getColor(entry) {
      return entry.files > 0 ? colorAt(entry.words / settings.maxWords) : "var(--text-faint)";
    }

    // ── gather data ──────────────────────────────────────────────────────────
    // records: every dated note, { dateStr, name, title, path, tags:Set, words:null|number }
    // dateMap: dateStr → { words, files, fileList: [record] } for the notes not excluded by tag.
    // Metadata is gathered once; word counts are read only for notes that are shown,
    // so excluded notes are never read unless the exclusion is removed.

    const records = [];
    const dateMap = new Map();

    // (Re)reads every note's metadata from Obsidian's index. Notes without a usable
    // date, or whose metadata can't be read, are left off the calendar.
    function gatherRecords() {
      records.length = 0;
      for (const file of app.vault.getMarkdownFiles()) {
        try {
          if (inTemplateFolder(file.path)) continue;
          const cache = app.metadataCache.getFileCache(file);
          const fm = cache?.frontmatter ?? {};
          const dateStr = resolveDate(file, fm);
          if (!dateStr) continue;
          records.push({
            dateStr,
            name: file.basename,
            title: displayName(file, fm),
            path: file.path,
            tags: tagsOf(cache),
            words: null,
          });
        } catch (err) {
          console.debug(`[${SCRIPT}] left ${file?.path} off the calendar`, err);
        }
      }
    }

    gatherRecords();

    const isExcluded = (rec) => settings.excludeTags.some(t => rec.tags.has(t));

    // Word counts survive updates and re-opening the note:
    // path → { mtime, size, words }, reused while the file is unchanged.
    const WORD_CACHE = (window.__wcalWordCache ??= new Map());

    async function readWords(rec) {
      const file = app.vault.getAbstractFileByPath(rec.path);
      if (!file) throw new Error("file not found in vault");
      const { mtime, size } = file.stat;
      const hit = WORD_CACHE.get(rec.path);
      if (hit && hit.mtime === mtime && hit.size === size) return hit.words;
      const words = countWords(await app.vault.cachedRead(file));
      WORD_CACHE.set(rec.path, { mtime, size, words });
      return words;
    }

    // Read word counts in parallel batches (thousands of sequential reads are slow).
    const BATCH_SIZE = 64;
    async function ensureWords(list) {
      const todo = list.filter(r => r.words == null);
      for (let i = 0; i < todo.length; i += BATCH_SIZE) {
        await Promise.all(todo.slice(i, i + BATCH_SIZE).map(async (rec) => {
          try {
            rec.words = await readWords(rec);
          } catch (err) {
            rec.words = 0;
            console.debug(`[${SCRIPT}] could not count words in ${rec.path}`, err);
          }
        }));
      }
    }

    // Rebuild dateMap for the current tag exclusions, reading any word counts still missing.
    let dataGen = 0;
    async function refreshData() {
      const gen = ++dataGen;
      const visible = records.filter(r => !isExcluded(r));
      await ensureWords(visible);
      if (gen !== dataGen) return;   // a newer refresh started while this one was reading
      dateMap.clear();
      for (const rec of visible) {
        let entry = dateMap.get(rec.dateStr);
        if (!entry) dateMap.set(rec.dateStr, entry = { words: 0, files: 0, fileList: [] });
        entry.files += 1;
        entry.words += rec.words;
        entry.fileList.push(rec);
      }
      for (const entry of dateMap.values())
        entry.fileList.sort((a, b) => a.title.localeCompare(b.title));
    }

    await refreshData();

    // ── floating tooltip & popup ──────────────────────────────────────────────

    function removeFloats() {
      document.querySelector(".wcal-float-tip")?.remove();
      document.querySelector(".wcal-float-popup")?.remove();
    }

    function showTooltip(anchor, dateStr, entry) {
      document.querySelector(".wcal-float-tip")?.remove();
      const fileList = entry.fileList;
      if (!fileList.length) return;
      const rect = anchor.getBoundingClientRect();
      const tip = document.createElement("div");
      tip.className = "wcal-float-tip";
      tip.style.cssText = `
      position:fixed; z-index:9999; pointer-events:none;
      background:var(--background-primary);
      border:1px solid var(--background-modifier-border);
      border-radius:6px; padding:6px 10px;
      font-family:var(--font-interface); font-size:12px; color:var(--text-normal);
      box-shadow:0 2px 8px rgba(0,0,0,.35); max-width:220px; line-height:1.5;
      max-height:200px; overflow-y:auto;
      left:${rect.left}px; top:${rect.bottom + 5}px;
    `;
      const day = moment(dateStr, "YYYY-MM-DD", true);
      tip.innerHTML =
        `<div style="color:var(--text-muted);font-size:11px;margin-bottom:2px;">` +
        `${day.isValid() ? day.format("ddd D MMM YYYY") : dateStr} · ${entry.words.toLocaleString()} word${entry.words === 1 ? "" : "s"}</div>` +
        fileList.map(f => `<div>${escapeHtml(f.title)}</div>`).join("");
      document.body.appendChild(tip);
      const tr = tip.getBoundingClientRect();
      if (tr.right > window.innerWidth - 8)
        tip.style.left = `${window.innerWidth - tr.width - 8}px`;
    }

    function showPopup(anchor, dateStr, fileList) {
      removeFloats();
      const rect = anchor.getBoundingClientRect();
      const popup = document.createElement("div");
      popup.className = "wcal-float-popup";
      popup.style.cssText = `
      position:fixed; z-index:9999;
      background:var(--background-primary);
      border:1px solid var(--background-modifier-border);
      border-radius:6px; overflow:hidden;
      font-family:var(--font-interface); font-size:13px; color:var(--text-normal);
      box-shadow:0 4px 14px rgba(0,0,0,.4); min-width:160px; max-width:260px;
      left:${rect.left}px; top:${rect.bottom + 5}px;
    `;
      popup.innerHTML = `
      <div style="padding:6px 12px;font-size:10px;font-weight:600;
                  color:var(--text-muted);letter-spacing:.05em;
                  border-bottom:1px solid var(--background-modifier-border);">${dateStr}</div>
      <div style="max-height:220px;overflow-y:auto;padding:4px 0;">
        ${fileList.map(f =>
        `<div style="padding:5px 12px;">
            <a class="wcal-link" data-path="${escapeHtml(f.path)}"
               style="color:var(--text-accent);cursor:pointer;text-decoration:none;
                      display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"
               title="${escapeHtml(f.title === f.name ? f.path : `${f.title}\n${f.path}`)}">${escapeHtml(f.title)}</a>
          </div>`
      ).join("")}
      </div>
    `;
      document.body.appendChild(popup);

      const pr = popup.getBoundingClientRect();
      if (pr.right > window.innerWidth - 8) popup.style.left = `${window.innerWidth - pr.width - 8}px`;
      if (pr.bottom > window.innerHeight - 8) popup.style.top = `${rect.top - pr.height - 5}px`;

      popup.addEventListener("click", guarded("opening note", async (e) => {
        const a = e.target.closest(".wcal-link");
        if (!a) return;
        e.stopPropagation();
        popup.remove();
        const file = app.vault.getAbstractFileByPath(a.dataset.path);
        if (!file) throw new Error(`"${a.dataset.path}" no longer exists`);
        await app.workspace.getLeaf(false).openFile(file);
      }));

      setTimeout(() => {
        document.addEventListener("click", () => popup.remove(), { once: true });
      }, 0);
    }

    // ── render ────────────────────────────────────────────────────────────────
    // Two views: "month" (one month, dots = notes) and "year" (twelve mini months).
    // Both color days by words written. The chosen view is remembered in the settings
    // file, unless the view is locked (wordCalendarMonth.js / wordCalendarYear.js).
    //
    // Width: the day grid (or the grid of months) sets the calendar's width. The
    // header, legend and settings take that width instead of widening it, so the
    // right edge of the nav buttons always lines up with the right edge of the grid.
    //
    // Events are delegated to one host element (set up once below), so re-rendering
    // only replaces HTML instead of attaching listeners to hundreds of day cells.

    let current = thisMonth();
    let settingsOpen = false;

    const EMPTY_ENTRY = { words: 0, files: 0, fileList: [] };
    const DOW = ["S", "M", "T", "W", "T", "F", "S"];

    const CSS = `
  .wcal { font-family:var(--font-interface); padding:8px; user-select:none; width:fit-content; }
  .wcal-header, .wcal-legend, .wcal-settings {
    width:0; min-width:100%; box-sizing:border-box;   /* follow the grid's width, never set it */
  }
  .wcal-header { display:flex; flex-wrap:wrap; align-items:center; gap:6px; margin-bottom:12px; }
  .wcal-title { font-size:16px; font-weight:600; color:var(--text-normal); white-space:nowrap; }
  .wcal-title-link { cursor:pointer; border-radius:4px; }
  .wcal-title-link:hover { color:var(--text-accent); }
  .wcal-nav { display:flex; gap:4px; margin-left:auto; }
  .wcal-nav button {
    background:var(--background-modifier-hover);
    border:1px solid var(--background-modifier-border);
    border-radius:4px; color:var(--text-muted);
    cursor:pointer; font-size:13px; line-height:1; padding:3px 9px;
  }
  .wcal-nav button:hover { background:var(--background-modifier-border); color:var(--text-normal); }
  .wcal-days { display:grid; grid-template-columns:repeat(7,36px); gap:3px; }
  .wcal-dow { text-align:center; font-size:9px; color:var(--text-faint); height:16px; line-height:16px; }
  .wcal-cell {
    width:36px; height:46px; display:flex; flex-direction:column;
    align-items:center; justify-content:space-between;
    padding:5px 2px; border-radius:4px; box-sizing:border-box;
  }
  .wcal-day-num { font-size:11px; font-weight:500; line-height:1; }
  .wcal-dots-row { display:flex; flex-wrap:wrap; justify-content:center; align-items:center; gap:2px; max-width:26px; }
  .wcal-dot { width:5px; height:5px; border-radius:50%; flex-shrink:0; }   /* 4 per row, then wrap */
  .wcal-year { display:grid; grid-template-columns:repeat(4,auto); gap:14px 18px; align-items:start; }
  @media (max-width:560px) { .wcal-year { grid-template-columns:repeat(3,auto); } }
  @media (max-width:420px) { .wcal-year { grid-template-columns:repeat(2,auto); } }
  .wcal-ym-name {
    font-size:12px; font-weight:600; color:var(--text-muted);
    margin-bottom:4px; width:fit-content;
  }
  .wcal-ym-name[data-month] { cursor:pointer; }
  .wcal-ym-name[data-month]:hover { color:var(--text-accent); }
  .wcal-ym-days { display:grid; grid-template-columns:repeat(7,13px); gap:2px; }
  .wcal-ydow { text-align:center; font-size:8px; color:var(--text-faint); height:11px; line-height:11px; }
  .wcal-ycell { width:13px; height:13px; border-radius:3px; box-sizing:border-box; }
  .wcal-legend { margin-top:14px; display:flex; flex-direction:column; gap:6px;
                 font-size:11px; color:var(--text-muted); }
  .wcal-scale { display:flex; align-items:center; gap:6px; white-space:nowrap; }
  .wcal-scale-bar { flex:1; height:8px; border-radius:4px; min-width:40px; max-width:50px; }
  .wcal-legend-note { color:var(--text-faint); }
  .wcal-settings { margin-top:16px; border-top:1px solid var(--background-modifier-border); padding-top:10px; }
  .wcal-settings summary {
    cursor:pointer; font-size:12px; color:var(--text-muted);
    list-style:none; outline:none;
  }
  .wcal-settings summary::-webkit-details-marker { display:none; }
  .wcal-settings summary::before { content:"▸ "; }
  .wcal-settings[open] summary::before { content:"▾ "; }
  .wcal-settings-body { margin-top:10px; display:flex; flex-direction:column; gap:8px; }
  .wcal-set-row { display:flex; align-items:center; gap:10px; font-size:12px; color:var(--text-muted); }
  .wcal-set-row span { min-width:100px; }
  .wcal-set-row select, .wcal-set-row input {
    background:var(--background-modifier-form-field);
    border:1px solid var(--background-modifier-border);
    border-radius:4px; color:var(--text-normal);
    font-family:var(--font-interface); font-size:12px; padding:3px 6px;
  }
  .wcal-set-row input[type=number] { width:60px; }
  .wcal-set-row input[type=text] { width:140px; }
`;

    // Style once, then a host element that render() fills and that owns all listeners.
    container.createEl("style", { text: CSS });
    const host = container.createDiv();
    component.register(removeFloats);   // don't leave a tooltip behind when the note closes

    const render = (month = current) => {
      try {
        current = monthOf(month.year, month.month);
        removeFloats();
        renderView();
      } catch (err) {
        showError(err, "rendering the calendar failed");
      }
    };

    // Switch between "month" and "year" and remember the choice (no-op when locked).
    const setView = guarded("switching view", async (view, month = current) => {
      if (!LOCKED_VIEW && settings.view !== view) {
        settings = { ...settings, view };
        await saveSettings();
      }
      render(month);
    });

    // Leading blanks so the 1st lands under the right weekday (weeks start on Sunday).
    const leadingBlanks = (month) => new Date(month.year, month.month - 1, 1).getDay();

    function monthGridHtml(month, todayStr) {
      let html = `<div class="wcal-days">`;
      for (const d of DOW) html += `<div class="wcal-dow">${d}</div>`;
      html += `<div></div>`.repeat(leadingBlanks(month));

      for (let d = 1; d <= daysInMonth(month); d++) {
        const dateStr = ymd(month.year, month.month, d);
        const entry = dateMap.get(dateStr) ?? EMPTY_ENTRY;
        const color = getColor(entry);
        const dots = Math.min(settings.maxDots, entry.files);   // one dot per note, capped
        const isToday = dateStr === todayStr;

        const dotHtml = `<div class="wcal-dot" style="background:${color};"></div>`.repeat(dots);

        const shaded = entry.files > 0;
        const bg = isToday ? "var(--interactive-accent)22" : shaded ? color + "18" : "";
        const border = isToday
          ? "1px solid var(--interactive-accent)"
          : shaded ? `1px solid ${color}55` : "1px solid var(--background-modifier-border)";

        html += `<div class="wcal-cell" data-date="${dateStr}"
        style="background:${bg};border:${border};cursor:${shaded ? "pointer" : "default"};">
        <div class="wcal-day-num" style="color:${color}">${d}</div>
        <div class="wcal-dots-row">${dotHtml}</div>
      </div>`;
      }
      return html + `</div>`;
    }

    function yearGridHtml(year, todayStr) {
      const dowHtml = DOW.map(d => `<div class="wcal-ydow">${d}</div>`).join("");
      let html = `<div class="wcal-year">`;
      for (let m = 1; m <= 12; m++) {
        const month = monthOf(year, m);
        let monthFiles = 0, monthWords = 0;
        let cells = `<div></div>`.repeat(leadingBlanks(month));

        for (let d = 1; d <= daysInMonth(month); d++) {
          const dateStr = ymd(year, m, d);
          const entry = dateMap.get(dateStr) ?? EMPTY_ENTRY;
          monthFiles += entry.files;
          monthWords += entry.words;
          const bg = entry.files > 0 ? getColor(entry) : "var(--background-modifier-border)";
          const today = dateStr === todayStr
            ? "outline:1.5px solid var(--interactive-accent);outline-offset:1px;" : "";
          cells += `<div class="wcal-ycell" data-date="${dateStr}"
            style="background:${bg};${today}cursor:${entry.files ? "pointer" : "default"};"></div>`;
        }

        // In the year-only version month names aren't links (there is no month view to open).
        const summary = `${monthFiles} note${monthFiles === 1 ? "" : "s"} · ${monthWords.toLocaleString()} words`;
        const nameAttrs = LOCKED_VIEW === "year"
          ? `title="${escapeHtml(summary)}"`
          : `data-month="${m}" title="${escapeHtml(summary + " — click to open")}"`;
        html += `<div class="wcal-ym">
          <div class="wcal-ym-name" ${nameAttrs}>${monthName(month)}</div>
          <div class="wcal-ym-days">${dowHtml}${cells}</div>
        </div>`;
      }
      return html + `</div>`;
    }

    function legendHtml(view) {
      // Gradient bar: 0 words on the left, max words on the right.
      const bar = `linear-gradient(to right, ${currentGradient().join(", ")})`;
      const note = view === "month"
        ? `1 dot per note (max ${settings.maxDots})`
        : LOCKED_VIEW ? "Click a day to see its notes" : "Click a month to open it";
      return `<div class="wcal-legend">
        <div class="wcal-scale">
          <span>0</span>
          <div class="wcal-scale-bar" style="background:${bar};"></div>
          <span>${settings.maxWords.toLocaleString()}+ words</span>
        </div>
        <div class="wcal-legend-note">${note}</div>
      </div>`;
    }

    function settingsHtml() {
      const gradientOptions = Object.entries(GRADIENT_LABELS)
        .map(([k, v]) => `<option value="${k}"${settings.colorGradient === k ? " selected" : ""}>${v}</option>`)
        .join("");
      const tagsValue = settings.excludeTags.map(t => "#" + t).join(", ");

      // Max dots only matters where the month view can be shown.
      const maxDotsRow = LOCKED_VIEW === "year" ? "" : `
      <div class="wcal-set-row">
        <span>Max dots</span>
        <input type="number" class="wcal-set-maxdots" min="1" max="10" value="${settings.maxDots}">
      </div>`;

      return `
  <details class="wcal-settings"${settingsOpen ? " open" : ""}>
    <summary>Settings</summary>
    <div class="wcal-settings-body">
      <div class="wcal-set-row">
        <span>Color gradient</span>
        <select class="wcal-set-gradient">${gradientOptions}</select>
      </div>${maxDotsRow}
      <div class="wcal-set-row">
        <span>Max words</span>
        <input type="number" class="wcal-set-maxwords" min="10" step="50" value="${settings.maxWords}">
      </div>
      <div class="wcal-set-row">
        <span>Exclude tags</span>
        <input type="text" class="wcal-set-excludetags" placeholder="#tag, #other"
               title="Notes with any of these tags are left off the calendar (comma or space separated)"
               value="${escapeHtml(tagsValue)}">
      </div>
    </div>
  </details>`;
    }

    const renderView = () => {
      const view = currentView();
      const todayStr = localYmd(new Date());

      // Month view: the year in the title opens the year view (unless locked to month).
      // Year view: each month name opens that month (unless locked to year).
      const title = view === "year"
        ? `<span class="wcal-title">${current.year}</span>`
        : LOCKED_VIEW === "month"
          ? `<span class="wcal-title">${monthName(current)} ${current.year}</span>`
          : `<span class="wcal-title">${monthName(current)} <span class="wcal-title-link wcal-to-year"
               title="Show all of ${current.year}">${current.year}</span></span>`;

      let html = `
<div class="wcal">
  <div class="wcal-header">
    ${title}
    <div class="wcal-nav">
      <button class="wcal-prev" title="Previous ${view}">&#8249;</button>
      <button class="wcal-today">today</button>
      <button class="wcal-next" title="Next ${view}">&#8250;</button>
    </div>
  </div>`;

      html += view === "year" ? yearGridHtml(current.year, todayStr) : monthGridHtml(current, todayStr);
      html += legendHtml(view);

      if (SHOW_SETTINGS) html += settingsHtml();
      html += `</div>`; // .wcal

      host.innerHTML = html;
    };

    // ── events (delegated, attached once) ────────────────────────────────────

    const navStep = () => currentView() === "year" ? 12 : 1;   // in months
    const cellEntry = (cell) => dateMap.get(cell.dataset.date) ?? EMPTY_ENTRY;

    // Hover: mouseover/mouseout bubble; ignore moves between a cell's own children.
    host.addEventListener("mouseover", (e) => {
      const cell = e.target.closest("[data-date]");
      if (!cell || cell.contains(e.relatedTarget)) return;
      showTooltip(cell, cell.dataset.date, cellEntry(cell));
    });
    host.addEventListener("mouseout", (e) => {
      const cell = e.target.closest("[data-date]");
      if (!cell || cell.contains(e.relatedTarget)) return;
      document.querySelector(".wcal-float-tip")?.remove();
    });

    host.addEventListener("click", (e) => {
      const t = e.target;
      if (t.closest(".wcal-prev")) return render(addMonths(current, -navStep()));
      if (t.closest(".wcal-next")) return render(addMonths(current, navStep()));
      if (t.closest(".wcal-today")) return render(thisMonth());
      if (t.closest(".wcal-to-year")) return setView("year");
      const monthLink = t.closest(".wcal-ym-name[data-month]");
      if (monthLink) return setView("month", monthOf(current.year, Number(monthLink.dataset.month)));
      const cell = t.closest("[data-date]");
      if (cell) {
        const entry = cellEntry(cell);
        if (entry.fileList.length) showPopup(cell, cell.dataset.date, entry.fileList);
      }
    });

    // Settings panel open-state tracking ("toggle" doesn't bubble, so listen in the capture phase)
    host.addEventListener("toggle", (e) => {
      if (e.target.classList?.contains("wcal-settings")) settingsOpen = e.target.open;
    }, true);

    // Settings inputs — save and re-render on change.
    // Invalid input is rejected with a notice and the field is reset.
    const SETTING_FIELDS = {
      "wcal-set-gradient": v => ({ colorGradient: v }),
      "wcal-set-maxdots": v => ({ maxDots: parseInt(v, 10) }),
      "wcal-set-maxwords": v => ({ maxWords: parseInt(v, 10) }),
      "wcal-set-excludetags": v => ({ excludeTags: v }),
    };
    host.addEventListener("change", guarded("changing a setting", async (e) => {
      const field = Object.keys(SETTING_FIELDS).find(c => e.target.classList?.contains(c));
      if (!field) return;
      const raw = SETTING_FIELDS[field](e.target.value);
      const accepted = sanitizeSettings(raw, {});   // only the keys whose values are valid
      if (Object.keys(raw).some(k => !Object.hasOwn(accepted, k))) {
        new Notice(`${SCRIPT}: "${e.target.value}" isn't a valid value for that setting.`);
        render(current);
        return;
      }
      const next = { ...settings, ...accepted };
      if (JSON.stringify(next) === JSON.stringify(settings)) {
        render(current);   // same value (e.g. retyped tags): just normalize the field
        return;
      }
      settings = next;
      await saveSettings();
      if ("excludeTags" in accepted) await refreshData();
      render(current);
    }));

    render(current);

    // ── updates ───────────────────────────────────────────────────────────────
    // 2.5 s after the last change to a note (and while the calendar is shown),
    // re-read the notes and redraw, keeping the month or year being shown. A hidden
    // calendar updates when it's shown again. Stops when the note is closed.

    async function reload() {
      // Don't replace a settings field while it's being typed in: update once it loses focus.
      const active = document.activeElement;
      if (active && host.contains(active) && active.matches("input, select")) {
        host.addEventListener("focusout", guarded("updating the calendar", reload), { once: true });
        return;
      }
      gatherRecords();
      await refreshData();
      render(current);
    }

    refreshOnChange(reload, (path) => path.endsWith(".md"));

    // Drop cached word counts of notes that are gone.
    component.registerEvent(app.vault.on("delete", (file) => WORD_CACHE.delete(file.path)));
    component.registerEvent(app.vault.on("rename", (file, oldPath) => WORD_CACHE.delete(oldPath)));

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[wordCalendar] unexpected failure", err));
