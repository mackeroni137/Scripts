// exerciseChart.js
// Line chart of training volume (sets × reps × weight) for the current note's
// `exercise`, over the last 360 days. Requires the Obsidian Charts plugin.
// Updates itself when notes change.
//
// Usage (in a js-engine block):
//   const script = "Scripts/exerciseChart.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;

const { moment } = obsidian;
const SCRIPT = "exerciseChart";

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });
const { frontmatter, prop, inFolder, wikiLink } = kit;

// The vault path a "[[wiki link]]" points to, resolved from `fromPath` the way
// Obsidian resolves links; null if the value isn't a link or the target is missing.
function linkTarget(value, fromPath) {
  const link = wikiLink(value);
  return link ? app.metadataCache.getFirstLinkpathDest(link, fromPath)?.path ?? null : null;
}

// ── chart ────────────────────────────────────────────────────────────────

// An ISO date or date-time (or a JS Date); returns a valid moment or null.
function toMoment(val) {
  if (val == null) return null;
  const m = val instanceof Date ? moment(val) : moment(String(val).trim(), moment.ISO_8601, true);
  return m.isValid() ? m : null;
}

const hasTag = (tags, tag) =>
  Array.isArray(tags) ? tags.includes(tag) : typeof tags === "string" && tags.includes(tag);

// Workouts live in the default new-note folder; fall back to the whole vault if unset.
const folder = (app.vault.getConfig?.("newFileFolderPath") ?? app.vault.config?.newFileFolderPath ?? "")
  .replace(/^\/+|\/+$/g, "");

let chart = null;

async function draw() {
  chart?.destroy?.();
  chart = null;
  container.empty();
  try {
    if (!context.file) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    const exercise = prop(frontmatter(context.file), "exercise");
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

    // A workout matches when its `exercise` is this exercise's name, or a link to
    // the note named after it in this note's folder.
    const dir = context.file.parent?.path ?? "";
    const exerciseNotePath = (dir && dir !== "/" ? `${dir}/` : "") + `${exercise}.md`;
    const isThisExercise = (value, fromPath) =>
      [].concat(value).some(v => String(v) === String(exercise) || linkTarget(v, fromPath) === exerciseNotePath);

    const cutoff = moment().subtract(360, "days");

    let skipped = 0;
    const rows = [];
    for (const file of app.vault.getMarkdownFiles()) {
      if (!inFolder(file.path, folder)) continue;
      const fm = frontmatter(file);
      if (!hasTag(prop(fm, "tags"), "workout")) continue;
      if (!isThisExercise(prop(fm, "exercise"), file.path)) continue;
      const sets = prop(fm, "sets"), reps = prop(fm, "reps"), weight = prop(fm, "weight");
      if (sets == null || reps == null) continue;

      const date = toMoment(prop(fm, "date"));
      const vol = Number(sets) * Number(reps) * Number(weight ?? 1);
      if (!date || !Number.isFinite(vol)) {
        skipped++;
        console.warn(`[${SCRIPT}] skipping ${file.path}: bad date or non-numeric sets/reps/weight`,
          { date: prop(fm, "date"), sets, reps, weight });
        continue;
      }
      if (date.isSameOrBefore(cutoff)) continue;
      rows.push({ date, vol });
    }
    rows.sort((a, b) => a.date.valueOf() - b.date.valueOf());

    const volumeByDate = new Map();
    for (const { date, vol } of rows) {
      const day = date.format("YYYY-MM-DD");
      volumeByDate.set(day, (volumeByDate.get(day) ?? 0) + vol);
    }

    if (volumeByDate.size === 0) {
      showCallout("info", "nothing to chart",
        `No workouts for "${exercise}" in the last 360 days` +
        (folder ? ` in "${folder}".` : "."));
    } else {
      const labels = [...volumeByDate.keys()];
      const data = [...volumeByDate.values()];

      chart = window.renderChart({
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
      }, container);
    }

    if (skipped > 0)
      showCallout("warning", `${skipped} workout(s) left out`,
        "They have an unreadable date or non-numeric sets/reps/weight (details in the developer console).");

  } catch (err) {
    showError(err);
  }
}

await draw();
component.register(() => chart?.destroy?.());
refreshOnChange(draw, (path) => path.endsWith(".md") && inFolder(path, folder) || path === context.file?.path);
