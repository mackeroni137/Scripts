// exerciseChart.js
// Line chart of training volume (sets × reps × weight) for the current note's
// `exercise`, over the last 360 days. Requires the Obsidian Charts plugin.

(async () => {

  const SCRIPT = "exerciseChart";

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

  // Accepts a Luxon DateTime, a JS Date or an ISO string; returns a valid DateTime or null.
  function toDateTime(val) {
    if (val == null) return null;
    let dt = null;
    if (DateTime.isDateTime(val)) dt = val;
    else if (val instanceof Date) dt = DateTime.fromJSDate(val);
    else dt = DateTime.fromISO(String(val).trim());
    return dt?.isValid ? dt : null;
  }

  const hasTag = (tags, tag) =>
    Array.isArray(tags) ? tags.includes(tag) : typeof tags === "string" && tags.includes(tag);

  try {

    const current = dv.current();
    if (!current) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    const exercise = current.exercise;
    if (exercise == null || String(exercise).trim() === "") {
      showCallout("warning", "no exercise set",
        "Add an `exercise` property to this note to chart its volume.");
      return;
    }

    if (typeof window.renderChart !== "function") {
      showCallout("warning", "Charts plugin not available",
        "Install and enable the Obsidian Charts plugin, then reload this note.");
      return;
    }

    let path = current.file.path.split("/");
    path.pop()
    let dir = path.join("/");

    const cutoff = DateTime.now().minus({ days: 360 });

    // Workouts live in the default new-note folder; fall back to the whole vault if unset.
    const folder = app.vault.getConfig?.("newFileFolderPath") ?? app.vault.config?.newFileFolderPath ?? "";
    const source = folder ? dv.pages(`"${folder}"`) : dv.pages();

    let skipped = 0;
    const rows = [];
    for (const p of source) {
      if (!hasTag(p.tags, "workout")) continue;
      const ex = String(p.exercise);
      if (!(ex === String(exercise) || ex.includes(`[[${dir}/${exercise}.md`))) continue;
      if (p.sets == null || p.reps == null) continue;

      const date = toDateTime(p.date);
      const vol = Number(p.sets) * Number(p.reps) * Number(p.weight ?? 1);
      if (!date || !Number.isFinite(vol)) {
        skipped++;
        console.warn(`[${SCRIPT}] skipping ${p.file.path}: bad date or non-numeric sets/reps/weight`,
          { date: p.date, sets: p.sets, reps: p.reps, weight: p.weight });
        continue;
      }
      if (date <= cutoff) continue;
      rows.push({ date, vol });
    }
    rows.sort((a, b) => a.date.toMillis() - b.date.toMillis());

    const volumeByDate = new Map();
    for (const { date, vol } of rows) {
      const day = date.toISODate();
      volumeByDate.set(day, (volumeByDate.get(day) ?? 0) + vol);
    }

    if (volumeByDate.size === 0) {
      showCallout("info", "nothing to chart",
        `No workouts for "${exercise}" in the last 360 days` +
        (folder ? ` in "${folder}".` : "."));
    } else {
      const labels = [...volumeByDate.keys()];
      const data = [...volumeByDate.values()];

      window.renderChart({
        type: "line",
        data: {
          labels,
          datasets: [{
            label: `Volume — ${exercise}`,
            data,
            borderColor: "#de1f72",
            backgroundColor: "#de1f7220",
            fill: true,
            tension: 0.3
          }]
        },
        options: {
          plugins: {
            legend: { labels: { font: { size: 18 } } }
          },
          scales: {
            y: {
              title: { display: true, text: "Volume (reps × sets × weight)", font: { size: 14 } },
              ticks: { font: { size: 12 } }
            },
            x: {
              title: { display: true, text: "Date", font: { size: 14 } },
              ticks: { maxRotation: 45, minRotation: 45, font: { size: 14 } }
            }
          }
        }
      }, dv.container);
    }

    if (skipped > 0)
      showCallout("warning", `${skipped} workout(s) left out`,
        "They have an unreadable date or non-numeric sets/reps/weight (details in the developer console).");

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[exerciseChart] unexpected failure", err));
