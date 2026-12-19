// Reads a vault file and renders its contents inline.
//
// Usage: embed in a dataviewjs code block in a note.
// The note must have a `source` (or `sources`) frontmatter field pointing to the
// file to read, as a path or a wiki-link. An optional `filetype` field renders the
// contents as a code block in that language:
//
//   ---
//   source: Notes/foo.md
//   ---
//
//   ```dataviewjs
//   await dv.view("Scripts/readFile")
//   ```

(async () => {

  const SCRIPT = "readFile";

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

    const current = dv.current();
    if (!current) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    let source = current.source ?? current.sources;
    const filetype = current.filetype;

    // A list of sources: use the first one.
    if (Array.isArray(source) || source?.array) {
      const list = Array.isArray(source) ? source : source.array();
      if (list.length > 1) console.warn(`[${SCRIPT}] several sources given; reading only the first`, list);
      source = list[0];
    }

    // Resolve Obsidian wiki-links: [[path|alias]] or [[path]] → path
    if (typeof source === "string") {
      const match = source.trim().match(/^\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]$/);
      source = match ? match[1] : source.trim();
    } else if (source?.path) {
      source = source.path;
    }

    if (!source) {
      showCallout("warning", "no source", "Add a `source` property with the path or link of the file to show.");
      return;
    }

    // Exact path first, then resolve it the way Obsidian resolves a link.
    const tfile = app.vault.getAbstractFileByPath(source)
      ?? app.metadataCache.getFirstLinkpathDest(source, current.file.path);
    if (!tfile || tfile.children) {
      showCallout("warning", "file not found", `No file matches "${source}".`);
      return;
    }

    let content;
    try {
      content = await app.vault.read(tfile);
    } catch (err) {
      showError(err, `could not read "${tfile.path}"`);
      return;
    }

    if (filetype == "md" || tfile.extension == "md") content = content.replace(/```/g, "\\`\\`\\`");
    if (filetype) {
      dv.paragraph("```" + filetype + "\n" + content + "\n```");
    } else {
      dv.paragraph(content);
    }

  } catch (err) {
    showError(err);
  }

})().catch(err => console.error("[readFile] unexpected failure", err));
