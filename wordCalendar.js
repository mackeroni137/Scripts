// wordCalendar.js
// Single-month calendar: dot count = word volume, dot/number color = file count.
// Settings are persisted to Scripts/wordCalendar.settings.json.
//
// Each note is placed on the day given by its `Date` property. Notes without a
// `Date` property fall back to their created date: a `created` property if the
// note has one, otherwise the file's creation time. Notes in the templates
// folder are left out.
//
// Usage (in a dataviewjs block):
//   eval(await dv.io.load("Scripts/wordCalendar.js"))

(async () => {

  const SCRIPT = "wordCalendar";

  // ── error reporting ──────────────────────────────────────────────────────

  function showCallout(type, title, message) {
    const box = dv.container.createDiv({ cls: "callout", attr: { "data-callout": type } });
    box.createDiv({ cls: "callout-title" })
      .createDiv({ cls: "callout-title-inner", text: `${SCRIPT}: ${title}` });
    box.createDiv({ cls: "callout-content" }).createEl("p", { text: message });
  }

  function showError(err, context = "something went wrong") {
    console.error(`[${SCRIPT}] ${context}`, err);
    showCallout("error", context, `${err?.message ?? err} (details in the developer console)`);
  }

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

  const GRADIENTS = {
    blue:   ["#1a5276","#1f618d","#2980b9","#5dade2","#aed6f1"],
    green:  ["#1e8449","#27ae60","#2ecc71","#82e0aa","#a9dfbf"],
    purple: ["#6c3483","#8e44ad","#a569bd","#c39bd3","#e8daef"],
    red:    ["#922b21","#c0392b","#e74c3c","#f1948a","#fadbd8"],
    orange: ["#935116","#ca6f1e","#e67e22","#f0b27a","#fdebd0"],
  };

  const GRADIENT_LABELS = {
    blue: "Blue", green: "Green", purple: "Purple", red: "Red", orange: "Orange",
  };

  // ── settings ─────────────────────────────────────────────────────────────

  const DEFAULT_SETTINGS = { maxDots: 5, wordsPerDot: 250, colorGradient: "blue" };
  let settings = { ...DEFAULT_SETTINGS };

  // Keep only valid values so a hand-edited settings file can't break rendering
  // (e.g. a non-numeric wordsPerDot would make Array(NaN) throw). Invalid values
  // fall back to `base`.
  function sanitizeSettings(raw, base = DEFAULT_SETTINGS) {
    const out = { ...base };
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    const maxDots = Number(raw.maxDots);
    if (Number.isInteger(maxDots) && maxDots >= 1 && maxDots <= 10) out.maxDots = maxDots;
    const wpd = Number(raw.wordsPerDot);
    if (Number.isFinite(wpd) && wpd >= 10) out.wordsPerDot = Math.round(wpd);
    if (Object.hasOwn(GRADIENTS, raw.colorGradient)) out.colorGradient = raw.colorGradient;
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

  // ── helpers ───────────────────────────────────────────────────────────────

  function toDateStr(val) {
    if (!val) return null;
    try {
      const s = val.toISODate ? val.toISODate() : String(val).slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
    } catch { return null; }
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

  // Which day a page belongs on: its Date property, otherwise its created date.
  // Returns { dateStr, source } or { dateStr: null, source, reason }.
  function resolveDate(page) {
    if (page.Date != null) {
      const dateStr = toDateStr(page.Date);
      return dateStr
        ? { dateStr, source: "date" }
        : { dateStr: null, source: "date", reason: `Date property "${page.Date}" is not a YYYY-MM-DD date` };
    }
    const createdProp = toDateStr(page.created);
    if (createdProp) return { dateStr: createdProp, source: "created" };
    const ctime = toDateStr(page.file?.ctime);
    if (ctime) return { dateStr: ctime, source: "created" };
    return { dateStr: null, source: "created", reason: "no Date property and no usable created date" };
  }

  function countWords(content) {
    return (content
      .replace(/^---\n[\s\S]*?\n---\n?/, "")
      .replace(/```[\s\S]*?```/g, "")
      .match(/\S+/g) ?? []
    ).length;
  }

  function getColor(fileCount) {
    if (fileCount === 0) return "var(--text-faint)";
    const g = GRADIENTS[settings.colorGradient] ?? GRADIENTS.blue;
    return g[Math.min(fileCount - 1, g.length - 1)];
  }

  function getDotCount(words) {
    if (words === 0) return 0;
    return Math.min(settings.maxDots, Math.ceil(words / settings.wordsPerDot));
  }

  // ── gather data (once) ───────────────────────────────────────────────────
  // dateMap: dateStr → { words, files, fileList: [{name, path}] }

  const dateMap = new Map();
  const skipped = [];     // pages that couldn't be placed on a date: { name, path, reason }
  const unreadable = [];  // pages whose word count couldn't be read: { name, path, reason }
  const placed = [];      // { page, entry }

  for (const page of dv.pages()) {
    try {
      if (inTemplateFolder(page.file.path)) continue;
      const { dateStr, source, reason } = resolveDate(page);
      if (!dateStr) {
        skipped.push({ name: page.file.name, path: page.file.path, reason });
        continue;
      }
      if (!dateMap.has(dateStr)) dateMap.set(dateStr, { words: 0, files: 0, fileList: [] });
      const entry = dateMap.get(dateStr);
      entry.files += 1;
      entry.fileList.push({ name: page.file.name, path: page.file.path, source });
      placed.push({ page, entry });
    } catch (err) {
      skipped.push({ name: page?.file?.name ?? "?", path: page?.file?.path ?? "", reason: err?.message ?? String(err) });
    }
  }

  // Read word counts in parallel batches (thousands of sequential reads are slow).
  const BATCH_SIZE = 64;
  for (let i = 0; i < placed.length; i += BATCH_SIZE) {
    await Promise.all(placed.slice(i, i + BATCH_SIZE).map(async ({ page, entry }) => {
      try {
        const file = app.vault.getAbstractFileByPath(page.file.path);
        if (!file) throw new Error("file not found in vault");
        entry.words += countWords(await app.vault.cachedRead(file));
      } catch (err) {
        unreadable.push({ name: page.file.name, path: page.file.path, reason: err?.message ?? String(err) });
      }
    }));
  }

  if (skipped.length) console.warn(`[${SCRIPT}] ${skipped.length} note(s) left off the calendar`, skipped);
  if (unreadable.length) console.warn(`[${SCRIPT}] ${unreadable.length} note(s) could not be read`, unreadable);

  // ── floating tooltip & popup ──────────────────────────────────────────────

  function removeFloats() {
    document.querySelector(".wcal-float-tip")?.remove();
    document.querySelector(".wcal-float-popup")?.remove();
  }

  // Marks notes placed by their created date rather than a Date property.
  const createdTag = (f) => f.source === "created"
    ? ` <span style="color:var(--text-faint);font-size:10px;">(created)</span>` : "";

  function showTooltip(anchor, fileList) {
    document.querySelector(".wcal-float-tip")?.remove();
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
    tip.innerHTML = fileList.map(f => `<div>${escapeHtml(f.name)}${createdTag(f)}</div>`).join("");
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
               title="${escapeHtml(f.name)}">${escapeHtml(f.name)}${createdTag(f)}</a>
          </div>`
        ).join("")}
      </div>
    `;
    document.body.appendChild(popup);

    const pr = popup.getBoundingClientRect();
    if (pr.right  > window.innerWidth  - 8) popup.style.left = `${window.innerWidth  - pr.width  - 8}px`;
    if (pr.bottom > window.innerHeight - 8) popup.style.top  = `${rect.top - pr.height - 5}px`;

    popup.querySelectorAll(".wcal-link").forEach(a => {
      a.addEventListener("click", guarded("opening note", async (e) => {
        e.stopPropagation();
        popup.remove();
        const file = app.vault.getAbstractFileByPath(a.dataset.path);
        if (!file) throw new Error(`"${a.dataset.path}" no longer exists`);
        await app.workspace.getLeaf(false).openFile(file);
      }));
    });

    setTimeout(() => {
      document.addEventListener("click", () => popup.remove(), { once: true });
    }, 0);
  }

  // ── render ────────────────────────────────────────────────────────────────

  let current = DateTime.now().startOf("month");
  let settingsOpen = false;

  const render = (month) => {
    try {
      renderMonth(month);
    } catch (err) {
      showError(err, "rendering the calendar failed");
    }
  };

  const renderMonth = (month) => {
    current = month;
    removeFloats();
    const todayStr = DateTime.now().toFormat("yyyy-MM-dd");
    const offset   = month.startOf("month").weekday % 7;

    let html = `
<style>
  .wcal { font-family:var(--font-interface); padding:8px; user-select:none; width:fit-content; }
  .wcal-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:12px; }
  .wcal-title { font-size:16px; font-weight:600; color:var(--text-normal); }
  .wcal-nav { display:flex; gap:4px; }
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
  .wcal-dots-row { display:flex; flex-wrap:wrap; justify-content:center; align-items:center; gap:1px; max-width:30px; }
  .wcal-dot { border-radius:50%; flex-shrink:0; }
  .wcal-legend { margin-top:14px; display:flex; flex-wrap:wrap; gap:8px 14px;
                 font-size:11px; color:var(--text-muted); align-items:center; }
  .wcal-swatch { width:9px; height:9px; border-radius:50%; display:inline-block; margin-right:3px; vertical-align:middle; }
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
  .wcal-problem { margin-top:6px; font-size:11px; color:var(--text-warning, var(--text-muted)); cursor:help; }
</style>
<div class="wcal">
  <div class="wcal-header">
    <span class="wcal-title">${month.toFormat("MMMM yyyy")}</span>
    <div class="wcal-nav">
      <button class="wcal-prev">&#8249;</button>
      <button class="wcal-today">today</button>
      <button class="wcal-next">&#8250;</button>
    </div>
  </div>
  <div class="wcal-days">`;

    for (const d of ["S","M","T","W","T","F","S"])
      html += `<div class="wcal-dow">${d}</div>`;

    for (let i = 0; i < offset; i++) html += `<div></div>`;

    for (let d = 1; d <= month.daysInMonth; d++) {
      const dateStr = month.set({ day: d }).toFormat("yyyy-MM-dd");
      const entry   = dateMap.get(dateStr) ?? { words: 0, files: 0, fileList: [] };
      const color   = getColor(entry.files);
      const dots    = getDotCount(entry.words);
      const dotPx   = dots <= 2 ? 5 : dots <= 4 ? 4 : 3;
      const isToday = dateStr === todayStr;

      const dotHtml = Array(dots).fill(0)
        .map(() => `<div class="wcal-dot" style="width:${dotPx}px;height:${dotPx}px;background:${color};"></div>`)
        .join("");

      const bg     = isToday ? "var(--interactive-accent)22" : entry.files > 0 ? color + "18" : "";
      const border = isToday
        ? "1px solid var(--interactive-accent)"
        : entry.files > 0 ? `1px solid ${color}55` : "1px solid var(--background-modifier-border)";

      html += `<div class="wcal-cell" data-date="${dateStr}"
        style="background:${bg};border:${border};cursor:${entry.fileList.length ? "pointer" : "default"};">
        <div class="wcal-day-num" style="color:${color}">${d}</div>
        <div class="wcal-dots-row">${dotHtml}</div>
      </div>`;
    }

    html += `</div>`; // .wcal-days

    // Legend
    html += `<div class="wcal-legend"><span>Files:</span>`;
    for (let i = 1; i <= 5; i++)
      html += `<span><span class="wcal-swatch" style="background:${getColor(i)};"></span>${i === 5 ? "5+" : i}</span>`;
    html += `<span style="margin-left:10px;color:var(--text-faint);">1 dot per ${settings.wordsPerDot} words (max ${settings.maxDots})</span>`;
    html += `</div>`;

    // Problems found while gathering data (names listed on hover, full list in the console)
    const problemNote = (list, text) => {
      if (!list.length) return "";
      const shown = list.slice(0, 20).map(p => `${p.path}: ${p.reason}`);
      if (list.length > 20) shown.push(`…and ${list.length - 20} more (see the developer console)`);
      return `<div class="wcal-problem" title="${escapeHtml(shown.join("\n"))}">⚠ ${list.length} ${text}</div>`;
    };
    html += problemNote(skipped, `note${skipped.length === 1 ? "" : "s"} left off the calendar (no usable date)`);
    html += problemNote(unreadable, `note${unreadable.length === 1 ? "" : "s"} couldn't be read, so their words aren't counted`);

    // Settings panel
    const gradientOptions = Object.entries(GRADIENT_LABELS)
      .map(([k, v]) => `<option value="${k}"${settings.colorGradient === k ? " selected" : ""}>${v}</option>`)
      .join("");

    html += `
  <details class="wcal-settings"${settingsOpen ? " open" : ""}>
    <summary>Settings</summary>
    <div class="wcal-settings-body">
      <div class="wcal-set-row">
        <span>Color gradient</span>
        <select class="wcal-set-gradient">${gradientOptions}</select>
      </div>
      <div class="wcal-set-row">
        <span>Max dots</span>
        <input type="number" class="wcal-set-maxdots" min="1" max="10" value="${settings.maxDots}">
      </div>
      <div class="wcal-set-row">
        <span>Words per dot</span>
        <input type="number" class="wcal-set-wpd" min="10" step="10" value="${settings.wordsPerDot}">
      </div>
    </div>
  </details>`;

    html += `</div>`; // .wcal

    dv.container.innerHTML = html;

    // Nav
    dv.container.querySelector(".wcal-prev").onclick  = () => render(current.minus({ months: 1 }));
    dv.container.querySelector(".wcal-next").onclick  = () => render(current.plus({ months: 1 }));
    dv.container.querySelector(".wcal-today").onclick = () => render(DateTime.now().startOf("month"));

    // Cell hover + click
    dv.container.querySelectorAll(".wcal-cell[data-date]").forEach(cell => {
      const entry = dateMap.get(cell.dataset.date) ?? { fileList: [] };
      cell.addEventListener("mouseenter", () => showTooltip(cell, entry.fileList));
      cell.addEventListener("mouseleave", () => document.querySelector(".wcal-float-tip")?.remove());
      if (entry.fileList.length)
        cell.addEventListener("click", () => showPopup(cell, cell.dataset.date, entry.fileList));
    });

    // Settings panel open-state tracking
    const det = dv.container.querySelector(".wcal-settings");
    det.addEventListener("toggle", () => { settingsOpen = det.open; });

    // Settings inputs — save and re-render on change
    // Invalid input is rejected with a notice and the field is reset.
    const onSetting = (selector, apply) => {
      dv.container.querySelector(selector).addEventListener("change", guarded("changing a setting", async (e) => {
        const next = sanitizeSettings(apply(e.target.value), settings);
        const changed = Object.keys(next).some(k => next[k] !== settings[k]);
        if (!changed) {
          new Notice(`${SCRIPT}: "${e.target.value}" isn't a valid value for that setting.`);
          render(current);
          return;
        }
        settings = next;
        await saveSettings();
        render(current);
      }));
    };
    onSetting(".wcal-set-gradient", v => ({ colorGradient: v }));
    onSetting(".wcal-set-maxdots",  v => ({ maxDots: parseInt(v, 10) }));
    onSetting(".wcal-set-wpd",      v => ({ wordsPerDot: parseInt(v, 10) }));
  };

  render(current);

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[wordCalendar] unexpected failure", err));
