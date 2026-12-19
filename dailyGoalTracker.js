// dailyGoalTracker.js
// Heatmap calendars of routine-task completion across the daily journal notes.
// Requires the Heatmap Calendar plugin (renderHeatmapCalendar).

(async () => {

  const SCRIPT = "dailyGoalTracker";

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

  try {

    const filepath = "Areas/Journal"
    const colorResolution = 255

    if (typeof renderHeatmapCalendar !== "function") {
      showCallout("warning", "Heatmap Calendar plugin not available",
        "Install and enable the Heatmap Calendar plugin, then reload this note.");
      return;
    }

    // valid task headings check
    const HEADINGS = ["Learning", "Morning afternoon routine", "Evening routine"];
    const checkHeading = (t) => HEADINGS.includes(t.section?.subpath);

    // creates a 2*n array of tasks and strips any link brackets
    const intensityPair = (t) => [String(t.text ?? "").replace(/[\[\]]/g, ""), t.checked ? 1 : 0];

    // daily notes are named YYYY-MM-DD; anything else can't be placed on the heatmap
    const isDateName = (name) => /^\d{4}-\d{2}-\d{2}$/.test(name);

    const journalPages = dv.pages(`"${filepath}"`).sort(p => p.file.name, "asc");
    const dailyPages = journalPages.where(p => isDateName(p.file.name));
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

    // look for the most recent daily note
    const latest = dailyPages.last();
    const currentDailyTasks = latest.file.tasks.where(checkHeading).map(intensityPair);

    if (currentDailyTasks.length === 0) {
      showCallout("warning", "no routine tasks in the latest daily note",
        `${latest.file.name} has no tasks under ${HEADINGS.map(h => `"${h}"`).join(", ")}, ` +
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
        entries: [],                // (required) populated in the DataviewJS loop below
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
    for (let page of dailyPages) {
      try {
        // get all tasks from the file
        let tasks = page.file.tasks.where(checkHeading).map(intensityPair);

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
              date: page.file.name, // Format YYYY-MM-DD
              intensity: intensity,
            });
          }

          if (dataPoints.hasOwnProperty(page.file.name)) {
            dataPoints[page.file.name] += task[1][0];
          } else {
            dataPoints[page.file.name] = task[1][0];
          }
        }
      } catch (err) {
        failedPages.push(page.file.name);
        console.error(`[${SCRIPT}] could not process ${page.file.path}`, err);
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
      dv.el("h2", title);
      try {
        renderHeatmapCalendar(dv.container, calendar);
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

    dv.el("p", currentDailyTasks.length)

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[dailyGoalTracker] unexpected failure", err));
