module.exports = async function (params) {
  const { app, quickAddApi } = params;

  // Change this to your frontmatter field name
  const FIELD_NAME = "exercise";
  const NEW_OPTION = "➕ Add new exercise...";

  // Get all pages using Dataview
  const dv = app.plugins.plugins.dataview?.api;
  if (!dv) {
    new Notice("Dataview is not enabled.");
    return;
  }

  // Get the configured template folder (supports core Templates and Templater)
  const templateFolder =
    app.internalPlugins.plugins["templates"]?.instance?.options?.folder ||
    app.plugins.plugins["templater-obsidian"]?.settings?.templates_folder ||
    "";

  // Collect field values
  let values = [];

  for (let page of dv.pages()) {
    if (templateFolder && page.file.path.startsWith(templateFolder + "/")) continue;
    if (page[FIELD_NAME]) {
      if (Array.isArray(page[FIELD_NAME])) {
        values.push(...page[FIELD_NAME]);
      } else {
        values.push(page[FIELD_NAME]);
      }
    }
  }

  // Remove duplicates and sort, then append the "add new" option
  values = [...new Set(values)].sort();
  values.push(NEW_OPTION);

  // Show suggester dropdown
  const selected = await quickAddApi.suggester(values, values);

  if (!selected) return;

  let exercise;
  if (selected === NEW_OPTION) {
    exercise = await quickAddApi.inputPrompt("New exercise name:");
    if (!exercise) return;
  } else {
    exercise = selected;
  }

  // Store value so it can be used in capture template
  params.variables["exercise"] = exercise;
};
