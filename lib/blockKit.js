// lib/blockKit.js
// Helpers shared by the js-engine scripts in this folder. Load with:
//   const kit = await engine.importJs("Scripts/lib/blockKit.js");
//   const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });

// ── note properties ──────────────────────────────────────────────────────

export const frontmatter = (file) => app.metadataCache.getFileCache(file)?.frontmatter ?? {};

// A property by name. A lower-case name also matches other spellings ("date" finds `Date:`);
// other names must match exactly (`Date` doesn't find `date:`).
export function prop(fm, name) {
  if (Object.hasOwn(fm, name)) return fm[name];
  if (name !== name.toLowerCase()) return undefined;
  const key = Object.keys(fm).find(k => k.toLowerCase() === name);
  return key === undefined ? undefined : fm[key];
}

// True for paths inside `folder`; an empty folder means the whole vault.
export const inFolder = (path, folder) => !folder || path.startsWith(folder.replace(/\/+$/, "") + "/");

// The link text of a "[[wiki link]]" or "![[embed]]" value (without heading or alias), or null.
export function wikiLink(value) {
  const m = String(value ?? "").trim().match(/^!?\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/);
  return m ? m[1].trim() : null;
}

// ── per-block helpers ────────────────────────────────────────────────────

export function block({ name, container, component }) {
  function showCallout(type, title, message) {
    const box = container.createDiv({ cls: "callout", attr: { "data-callout": type } });
    box.createDiv({ cls: "callout-title" })
      .createDiv({ cls: "callout-title-inner", text: `${name}: ${title}` });
    box.createDiv({ cls: "callout-content" }).createEl("p", { text: message });
  }

  function showError(err, what = "something went wrong") {
    console.error(`[${name}] ${what}`, err);
    showCallout("error", what, `${err?.message ?? err} (details in the developer console)`);
  }

  // Re-runs `draw` `delay` ms after the last change to a matching file, while the block
  // is shown (a hidden block refreshes when it is shown again). Ends with the block.
  // Listens to Obsidian's index of notes; pass rawFiles: true to also react to
  // create/modify of any file (needed for non-markdown files, which aren't indexed).
  function refreshOnChange(draw, matches, { delay = 2500, rawFiles = false } = {}) {
    let timer = null, stale = false, queue = Promise.resolve();
    const run = () => {
      stale = false;
      queue = queue.then(draw).catch(err => console.error(`[${name}] refresh failed`, err));
    };
    const fire = () => { if (container.isShown()) run(); else stale = true; };
    const onChange = (file, oldPath) => {
      if (!matches(file.path) && !(oldPath && matches(oldPath))) return;
      clearTimeout(timer);
      timer = setTimeout(fire, delay);
    };
    const vaultEvents = rawFiles ? ["create", "modify", "delete", "rename"] : ["delete", "rename"];
    component.registerEvent(app.metadataCache.on("changed", onChange));
    for (const ev of vaultEvents) component.registerEvent(app.vault.on(ev, onChange));
    component.register(container.onNodeInserted(() => { if (stale) run(); }));
    component.register(() => clearTimeout(timer));
  }

  return { showCallout, showError, refreshOnChange };
}
