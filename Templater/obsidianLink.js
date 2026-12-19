// Encodes an Obsidian file path as a clickable Obsidian deep-link in markdown.
//
// Usage in a template:
//   <% tp.user.obsidianLink("Archives/Projects/My File.md") %>
//   <% tp.user.obsidianLink(someFile) %>               → accepts a TFile too
//   <% tp.user.obsidianLink("path/to/file.md", "My Label") %>
//   <% tp.user.obsidianLink("path/to/file.md", null, "MyVault") %>
//
// Output:
//   [My File](obsidian://open?vault=Obsidian&file=Archives%2FProjects%2FMy%20File.md)

module.exports = function obsidianLink(file, label = null) {
  // Accept either a TFile object or a raw path string
  const vault = app.vault.getName();
  const filePath = (typeof file === "string" ? file : file?.path) ?? "";

  // Normalize slashes and strip leading slash
  const normalized = filePath.replace(/\\/g, "/").replace(/^\//, "");

  // Encode the full path (encodes "/" as "%2F", spaces as "%20", etc.)
  const encoded = encodeURIComponent(normalized);

  // Default label: filename without extension
  if (label == null) {
    const basename = normalized.split("/").pop() ?? normalized;
    label = basename.replace(/\.[^/.]+$/, "");
  }

  return `[${label}](obsidian://open?vault=${vault}&file=${encoded})`;
};
