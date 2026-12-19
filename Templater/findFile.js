// Opens a fuzzy file search and returns the selected TFile (or null if cancelled).
//
// Usage in a template:
//   <% const file = await tp.user.findFile() %>
//   <% const file = await tp.user.findFile(["md"]) %>                        → only .md files
//   <% const file = await tp.user.findFile([], "Resources/") %>              → path prefix
//   <% const file = await tp.user.findFile([], "", false, ..., [], ["workout"]) %> → tag filter
//   <% file?.path %>           → "Resources/Notes/foo.md"
//   <% file?.basename %>       → "foo"
//
// tp.system.suggester is the Templater-native equivalent of the Quick Switcher.
// app.workspace.trigger('switcher:open') can open the native modal but cannot
// return a value to a script, so suggester is the right tool here.

module.exports = async function findFile(fileTypes = [], filePath = "", showNewFile = false, newFilePrompt = "Create new file", newFileTemplate = "default", skipUserPrompt = false, tags = []) {
  const tp = app.plugins.plugins["templater-obsidian"].templater.current_functions_object;
  let files = app.vault.getFiles()
    .filter((f) => !filePath || f.path.startsWith(filePath))
    .filter((f) => fileTypes.length === 0 || fileTypes.includes(f.extension))
    .filter((f) => {
      if (tags.length === 0) return true;
      const cache = app.metadataCache.getFileCache(f);
      const fileTags = cache?.frontmatter?.tags ?? [];
      const normalizedTags = Array.isArray(fileTags) ? fileTags : [fileTags];
      return tags.every(t => normalizedTags.includes(t));
    })
    .sort((a, b) => a.path.localeCompare(b.path));
  let displayText = files.map((f) => f.path)

  if (showNewFile) {
    displayText = [...displayText, newFilePrompt];
    files = [...files, null];
  }

  let file = await tp.system.suggester(
    displayText,
    files,
    false, // return null on cancel instead of throwing
    "Search files..."
  );

  if (file === null && showNewFile) {
    file = await tp.user.createNewFilePrompt(newFilePrompt, filePath, false, newFileTemplate, skipUserPrompt);
  }

  return file; // TFile | null
};
