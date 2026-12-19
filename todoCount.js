// todoCount.js
// Writes the current note's task counts to its `Checked` / `Unchecked` properties
// (removes them when the note has no tasks).

(async () => {

  const SCRIPT = "todoCount";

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

  // Returns todo counts for a single page
  function getTodoCount(page) {
    const tasks = page.file.tasks ?? [];
    const unchecked = tasks.filter(t => !t.checked).length;
    const checked = tasks.filter(t => t.checked).length;
    return { unchecked, checked, total: unchecked + checked };
  }

  try {

    const current = dv.current();
    if (!current) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    const count = getTodoCount(current);
    const file = app.vault.getAbstractFileByPath(current.file.path);
    if (!file) throw new Error(`"${current.file.path}" was not found in the vault`);

    // Skip the write when nothing changed: every write re-renders this block.
    const fm = app.metadataCache.getFileCache(file)?.frontmatter ?? {};
    const upToDate = count.total === 0
      ? !("Checked" in fm) && !("Unchecked" in fm)
      : fm["Checked"] === count.checked && fm["Unchecked"] === count.unchecked;
    if (upToDate) return;

    try {
      await app.fileManager.processFrontMatter(file, (fm) => {
        if (count.total === 0) {
          delete fm["Checked"];
          delete fm["Unchecked"];
        } else {
          fm["Checked"] = count.checked;
          fm["Unchecked"] = count.unchecked;
        }
      });
    } catch (err) {
      // Usually malformed YAML in the note's frontmatter.
      showError(err, "could not update the note's properties");
    }

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[todoCount] unexpected failure", err));
