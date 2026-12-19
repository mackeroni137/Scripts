// exerciseTable.js
// Table of workouts in Areas/Workouts, newest first. If the current note has an
// `exercise` property, only that exercise is shown.

(async () => {

  const SCRIPT = "exerciseTable";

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

  const hasTag = (tags, tag) =>
    Array.isArray(tags) ? tags.includes(tag) : typeof tags === "string" && tags.includes(tag);

  try {

    const FOLDER = "Areas/Workouts";
    const currentExercise = dv.current()?.exercise;
    const pages = dv.pages(`"${FOLDER}"`)
      .where(p => hasTag(p.tags, "workout"))
      .where(p => !currentExercise || p.exercise === currentExercise)
      .sort(p => p.date, "desc");

    if (pages.length === 0) {
      showCallout("info", "no workouts found",
        currentExercise
          ? `No notes tagged "workout" for "${currentExercise}" in "${FOLDER}".`
          : `No notes tagged "workout" in "${FOLDER}".`);
      return;
    }

    dv.table(
      ["Date", "Exercise", "Sets", "Reps", "Weight", "Time"],
      pages.map(p => [
        p.date,
        p.exercise,
        p.sets,
        p.reps,
        p.weight ?? "-",
        p.time ?? "-",
      ])
    );

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[exerciseTable] unexpected failure", err));
