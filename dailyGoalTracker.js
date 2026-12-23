// dailyGoalTracker.js
// Heatmap calendars of routine-task completion across the daily journal notes.
// Requires the Heatmap Calendar plugin (renderHeatmapCalendar).
// Updates itself when journal notes change.
//
// Usage (in a js-engine block):
//   const script = "Scripts/dailyGoalTracker.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;

const SCRIPT = "dailyGoalTracker";
const filepath = "Areas/Journal"

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });
const { inFolder } = kit;

// ── tasks ────────────────────────────────────────────────────────────────

// Every task in a note, from Obsidian's index of the note:
// { text, checked, heading } where heading is the nearest heading above the task.
// A task counts as checked when anything other than a space is between its brackets.
// Cached per file while its mtime/size are unchanged, so a redraw only re-reads
// the notes that changed.
const taskCache = new Map();   // path → { mtime, size, tasks }

async function tasksOf(file) {
  const { mtime, size } = file.stat;
  const hit = taskCache.get(file.path);
  if (hit && hit.mtime === mtime && hit.size === size) return hit.tasks;
  const tasks = await readTasks(file);
  taskCache.set(file.path, { mtime, size, tasks });
  return tasks;
}

async function readTasks(file) {
  const cache = app.metadataCache.getFileCache(file);
  const items = (cache?.listItems ?? []).filter(i => i.task !== undefined);
  if (!items.length) return [];
  const lines = (await app.vault.cachedRead(file)).split(/\r?\n/);
  const headings = cache.headings ?? [];
  return items.map(item => {
    const line = item.position.start.line;
    let heading;
    for (const h of headings) {
      if (h.position.start.line < line) heading = h.heading;
      else break;
    }
    return {
      // "- [x] Read 10 pages" → "Read 10 pages" (also inside callouts and numbered lists)
      text: (lines[line] ?? "").replace(/^[\s>]*(?:[-*+]|\d+[.)])\s+\[.\]\s?/, "").trim(),
      checked: item.task !== " " && item.task !== "",
      heading,
    };
  });
}

async function draw() {
  container.empty();
  try {

    const colorResolution = 255

    if (typeof renderHeatmapCalendar !== "function") {
      showCallout("warning", "Heatmap Calendar plugin not available",
        "Install and enable the Heatmap Calendar plugin, then reload this note.");
      return;
    }

    // valid task headings check
    const HEADINGS = ["Learning", "Morning afternoon routine", "Evening routine"];
    const checkHeading = (t) => HEADINGS.includes(t.heading);

    // creates a 2*n array of tasks and strips any link brackets
    const intensityPair = (t) => [String(t.text ?? "").replace(/[\[\]]/g, ""), t.checked ? 1 : 0];

    // daily notes are named YYYY-MM-DD; anything else can't be placed on the heatmap
    const isDateName = (name) => /^\d{4}-\d{2}-\d{2}$/.test(name);

    const journalPages = app.vault.getMarkdownFiles()
      .filter(f => inFolder(f.path, filepath))
      .sort((a, b) => a.basename < b.basename ? -1 : a.basename > b.basename ? 1 : 0);
    const dailyPages = journalPages.filter(f => isDateName(f.basename));
    const ignored = journalPages.length - dailyPages.length;
    if (ignored > 0)
      console.warn(`[${SCRIPT}] ignoring ${ignored} note(s) in ${filepath} not named YYYY-MM-DD`);

    if (dailyPages.length === 0) {
      showCallout("warning", "no daily notes found",
        `No notes named YYYY-MM-DD were found in "${filepath}".`);
      return;
    }

    // store all relavent calendars
    let dataCalendars = {}

    // Read all daily notes' tasks up front, in parallel batches.
    const results = [];
    for (let i = 0; i < dailyPages.length; i += 64)
      results.push(...await Promise.allSettled(dailyPages.slice(i, i + 64).map(tasksOf)));

    // look for the most recent daily note
    const latest = dailyPages[dailyPages.length - 1];
    const latestResult = results[results.length - 1];
    if (latestResult.status === "rejected") throw latestResult.reason;
    const currentDailyTasks = latestResult.value.filter(checkHeading).map(intensityPair);

    if (currentDailyTasks.length === 0) {
      showCallout("warning", "no routine tasks in the latest daily note",
        `${latest.basename} has no tasks under ${HEADINGS.map(h => `"${h}"`).join(", ")}, ` +
        "so there is nothing to track.");
      return;
    }

    // initialize all heatmap calendars by task name
    for (let task of currentDailyTasks) {
      const name = task[0]

      dataCalendars[name] = {
        color: {    // (optional) defaults to green
          blue: ["#8cb9ff", "#69a3ff", "#428bff", "#1872ff", "#0058e2"], // first entry is considered default if supplied
          red: ["#ff9e82", "#ff7b55", "#ff4d1a", "#e73400", "#bd2a00"],
          orange: ["#ffa244", "#fd7f00", "#dd6f00", "#bf6000", "#9b4e00"],
          pink: ["#ff96cb", "#ff70b8", "#ff3a9d", "#ee0077", "#c30062"],
          orangeToRed: ["#ffdf04", "#ffbe04", "#ff9a03", "#ff6d02", "#ff2c01"]
        },
        defaultEntryIntensity: 0,   // (optional) defaults to 4
        intensityScaleStart: 0,    // (optional) defaults to lowest value passed to entries.intensity
        intensityScaleEnd: colorResolution,     // (optional) defaults to highest value passed to entries.intensity
        entries: [],                // (required) populated in the loop below
      }
    }

    dataCalendars["Daily Totals"] = {
      defaultEntryIntensity: 0,
      intensityScaleStart: 0,
      intensityScaleEnd: colorResolution,
      entries: []
    }

    const dataPoints = {}
    const failedPages = [];

    // populate all calendars with data from journal
    for (const [i, page] of dailyPages.entries()) {
      try {
        // get all tasks from the file
        const result = results[i];
        if (result.status === "rejected") throw result.reason;
        let tasks = result.value.filter(checkHeading).map(intensityPair);

        // merge tasks to add number of completions
        let mergedTasks = {};
        for (let i = 0; i < tasks.length; i++) {
          let key = tasks[i][0];
          let value = tasks[i][1];

          if (mergedTasks[key]) {
            mergedTasks[key][0] += value;
            mergedTasks[key][1] += 1;
          } else {
            mergedTasks[key] = [value, 1];
          }
        }

        for (let task of Object.entries(mergedTasks)) {
          if (!task) continue;
          let name = task[0];
          let intensity = task[1][0] / task[1][1] * colorResolution;

          // add data point
          if (intensity > 0 && dataCalendars.hasOwnProperty(name)) {
            dataCalendars[name].entries.push({
              date: page.basename, // Format YYYY-MM-DD
              intensity: intensity,
            });
          }

          if (dataPoints.hasOwnProperty(page.basename)) {
            dataPoints[page.basename] += task[1][0];
          } else {
            dataPoints[page.basename] = task[1][0];
          }
        }
      } catch (err) {
        failedPages.push(page.basename);
        console.error(`[${SCRIPT}] could not process ${page.path}`, err);
      }
    }

    // push entries to dataCalendars["Daily Totals"]
    for (let entry of Object.entries(dataPoints)) {
      let date = entry[0];
      let intensity = entry[1] / currentDailyTasks.length * colorResolution;
      dataCalendars["Daily Totals"].entries.push({
        date: date,
        intensity: intensity,
      });
    }

    // Render one calendar; a failure in one doesn't stop the others.
    const renderCalendar = (title, calendar) => {
      container.createEl("h2", { text: title });
      try {
        renderHeatmapCalendar(container, calendar);
      } catch (err) {
        showError(err, `rendering "${title}" failed`);
      }
    };

    renderCalendar("Daily Totals", dataCalendars["Daily Totals"]);

    // render all calendars
    for (let index of Object.keys(dataCalendars)) {
      if (index == "Daily Totals") continue;
      renderCalendar(index, dataCalendars[index]);
    }

    if (failedPages.length)
      showCallout("warning", `${failedPages.length} daily note(s) skipped`,
        `${failedPages.join(", ")} could not be processed (details in the developer console).`);

    container.createEl("p", { text: String(currentDailyTasks.length) });

  } catch (err) {
    showError(err);
  }
}

await draw();
refreshOnChange(draw, (path) => path.endsWith(".md") && inFolder(path, filepath));
