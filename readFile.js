// readFile.js
// Reads a vault file and renders its contents inline. Updates itself when the
// file (or this note's properties) change.
//
// The note must have a `source` (or `sources`) property pointing to the file to
// read, as a path or a wiki-link. An optional `filetype` property renders the
// contents as a code block in that language:
//
//   ---
//   source: Notes/foo.md
//   ---
//
//   ```js-engine
//   const script = "Scripts/readFile.js";
//   const ctx = await engine.internal.getContextForMarkdownCallingJSFile(context.file?.path ?? "", script);
//   return (await engine.internal.executeFile(script, { component, container, context: ctx })).result;
//   ```

const { MarkdownRenderer, TFile } = obsidian;
const SCRIPT = "readFile";

const kit = await engine.importJs("Scripts/lib/blockKit.js");
const { showCallout, showError, refreshOnChange } = kit.block({ name: SCRIPT, container, component });
const { frontmatter, prop, wikiLink } = kit;

// ── render ───────────────────────────────────────────────────────────────

// The source currently shown, so a change to it triggers a refresh; or, when the
// source doesn't exist (yet), its link text, so it's picked up once it's created.
let watchedPath = null, missingSource = null;

async function draw() {
  container.empty();
  watchedPath = missingSource = null;
  try {
    if (!context.file) {
      showCallout("warning", "no current note", "This script has to run inside a note.");
      return;
    }

    const fm = frontmatter(context.file);
    let source = prop(fm, "source") ?? prop(fm, "sources");
    const filetype = prop(fm, "filetype");

    // A list of sources: use the first one.
    if (Array.isArray(source)) {
      if (source.length > 1) console.warn(`[${SCRIPT}] several sources given; reading only the first`, source);
      source = source[0];
    }

    // Resolve Obsidian wiki-links: [[path|alias]] or [[path]] → path
    if (source != null) source = wikiLink(source) ?? String(source).trim();

    if (!source) {
      showCallout("warning", "no source", "Add a `source` property with the path or link of the file to show.");
      return;
    }

    // Exact path first, then resolve it the way Obsidian resolves a link.
    const exact = app.vault.getAbstractFileByPath(source);
    const tfile = exact instanceof TFile ? exact
      : exact ? null
      : app.metadataCache.getFirstLinkpathDest(source, context.file.path);
    if (!tfile) {
      missingSource = source;
      showCallout("warning", "file not found", `No file matches "${source}".`);
      return;
    }
    watchedPath = tfile.path;

    let content;
    try {
      content = await app.vault.read(tfile);
    } catch (err) {
      showError(err, `could not read "${tfile.path}"`);
      return;
    }

    if (filetype == "md" || tfile.extension == "md") content = content.replace(/```/g, "\\`\\`\\`");
    const md = filetype ? "```" + filetype + "\n" + content + "\n```" : content;
    await MarkdownRenderer.render(app, md, container.createDiv(), context.file.path, component);

  } catch (err) {
    showError(err);
  }
}

await draw();
if (context.file) {
  // rawFiles: the source may be a non-markdown file, which Obsidian doesn't index.
  refreshOnChange(draw, (path) =>
    path === context.file.path ||
    path === watchedPath ||
    // a missing source being created or renamed into place
    (missingSource != null && (path === missingSource ||
      app.metadataCache.getFirstLinkpathDest(missingSource, context.file.path)?.path === path)),
    { rawFiles: true });
}
