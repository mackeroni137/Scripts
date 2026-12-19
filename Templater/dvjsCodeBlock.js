// tagFilters: ["#daily", "#journal"]  — page must have ALL tags
// propertyFilters: [{ name: "mood", value: "happy" }, ...]  — page must match ALL properties (exact)
function insertCodeBlock(filepath) {
  const file = app.vault.getAbstractFileByPath(filepath);
  if (!file) {
    new Notice(`dvjsCodeBlock: file not found — "${filepath}"`);
    return;
  }

  return `\`\`\`dataviewjs\neval(await dv.io.load("${filepath}"));\n\`\`\``
}

module.exports = insertCodeBlock;
