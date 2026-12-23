// todoCount.js
// Writes the current note's task counts to its `Checked` / `Unchecked` properties
// (removes them when the note has no tasks). Updates them again whenever the
// note changes, for as long as the note is open.
//
// Usage (in a js-engine block):
//   const script = "Scripts/todoCount.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;

const SCRIPT = "todoCount";

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });

// ── counting ─────────────────────────────────────────────────────────────

// Task counts from Obsidian's index of the note. A task counts as checked when
// anything other than a space is between its brackets ([x], [-], [/] …).
function getTodoCount(file) {
  const tasks = (app.metadataCache.getFileCache(file)?.listItems ?? []).filter(i => i.task !== undefined);
  const checked = tasks.filter(t => t.task !== " " && t.task !== "").length;
  return { unchecked: tasks.length - checked, checked, total: tasks.length };
}

async function update() {
  container.empty();
  try {
    const file = context.file;
    if (!file) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    const count = getTodoCount(file);

    // Skip the write when nothing changed: every write is itself a change to the note.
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
}

await update();
if (context.file) refreshOnChange(update, (path) => path === context.file.path);
