// exerciseTable.js
// Table of workouts in Areas/Workouts, newest first. If the current note has an
// `exercise` property, only that exercise is shown. Updates itself when notes change.
//
// Usage (in a js-engine block):
//   const script = "Scripts/exerciseTable.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;

const { MarkdownRenderer, moment } = obsidian;
const SCRIPT = "exerciseTable";
const FOLDER = "Areas/Workouts";

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });
const { frontmatter, prop, inFolder } = kit;

// ── table ────────────────────────────────────────────────────────────────

const hasTag = (tags, tag) =>
  Array.isArray(tags) ? tags.includes(tag) : typeof tags === "string" && tags.includes(tag);

// Dates are shown the way Dataview shows them ("December 01, 2026").
function formatValue(v) {
  if (v == null || v === "") return "-";
  if (Array.isArray(v)) return v.map(formatValue).join(", ");
  const s = String(v).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return moment(s, "YYYY-MM-DD").format("MMMM DD, YYYY");
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s)) return moment(s, moment.ISO_8601).format("h:mm A - MMMM DD, YYYY");
  return s;
}
const cell = (v) => formatValue(v).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

async function draw() {
  container.empty();
  try {
    const currentExercise = context.file ? prop(frontmatter(context.file), "exercise") : undefined;

    const pages = app.vault.getMarkdownFiles()
      .filter(f => inFolder(f.path, FOLDER))
      .map(f => frontmatter(f))
      .filter(fm => hasTag(prop(fm, "tags"), "workout"))
      .filter(fm => !currentExercise || prop(fm, "exercise") === currentExercise);

    // Newest first; notes without a date go last.
    const dateKey = (fm) => String(prop(fm, "date") ?? "");
    pages.sort((a, b) => dateKey(b).localeCompare(dateKey(a)));

    if (pages.length === 0) {
      showCallout("info", "no workouts found",
        currentExercise
          ? `No notes tagged "workout" for "${currentExercise}" in "${FOLDER}".`
          : `No notes tagged "workout" in "${FOLDER}".`);
      return;
    }

    const headers = ["Date", "Exercise", "Sets", "Reps", "Weight", "Time"];
    const rows = pages.map(fm => [
      prop(fm, "date"),
      prop(fm, "exercise"),
      prop(fm, "sets"),
      prop(fm, "reps"),
      prop(fm, "weight"),
      prop(fm, "time"),
    ]);
    const md = [
      `| ${headers.join(" | ")} |`,
      `| ${headers.map(() => "---").join(" | ")} |`,
      ...rows.map(r => `| ${r.map(cell).join(" | ")} |`),
    ].join("\n");

    await MarkdownRenderer.render(app, md, container.createDiv(), context.file?.path ?? "", component);

  } catch (err) {
    showError(err);
  }
}

await draw();
refreshOnChange(draw, (path) => inFolder(path, FOLDER) || path === context.file?.path);
