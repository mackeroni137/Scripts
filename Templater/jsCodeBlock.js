// Returns a js-engine code block that runs the given vault script.
// Accepts a TFile (e.g. from tp.user.findFile) or a vault path string:
//   <% tp.user.jsCodeBlock(await tp.user.findFile(["js"])) %>
//   <% tp.user.jsCodeBlock("Scripts/wordCalendar.js") %>
function jsCodeBlock(fileOrPath) {
  if (!fileOrPath) return ""; // suggester cancelled

  const filepath = typeof fileOrPath === "string" ? fileOrPath : fileOrPath.path;
  if (!app.vault.getAbstractFileByPath(filepath)) {
    new Notice(`jsCodeBlock: file not found — "${filepath}"`);
    return "";
  }

  return [
    "```js-engine",
    `const script = ${JSON.stringify(filepath)};`,
    `const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);`,
    `return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;`,
    "```",
  ].join("\n");
}

module.exports = jsCodeBlock;
