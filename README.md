# PDF Annotations

A PDF annotation panel for SiYuan, inspired by the annotation-management part of [Obsidian PDF++](https://github.com/RyotaUshio/obsidian-pdf-plus).

It does **not** modify PDF files, and it does **not** reimplement PDF++'s backlink-to-text-selection highlighting. It collects SiYuan's native PDF annotations into one panel.

## Features

- Scan PDFs under `data/assets` and read their annotation sidecars (`<pdf>.sya`).
- List annotations with:
  - quote/text;
  - PDF name;
  - page number;
  - color;
  - type (text / rectangle).
- Filter by PDF, color, type, and free text.
- Copy an annotation as a Markdown quote + SiYuan file-annotation reference.
- Insert the same Markdown into the active editor.
- Click an annotation to open the PDF at its annotation.
- **Auto capture**: when a new PDF annotation is created, prompt for a note and append the quote + note + annotation reference to a target document.
- **Note** button on each existing annotation to append it to the target document manually.

## Usage

1. Open **PDF Annotations** from the top bar icon or the command palette.
2. Open **PDF annotation settings** and set a **Target document** (or click **Use current document**).
3. Optionally enable/disable **Auto capture new annotations**.
4. Annotate a PDF; when the capture dialog appears, write a note and choose:
   - **Insert with note**;
   - **Insert without note**;
   - **Skip**.
5. Use the filters and **Copy** / **Insert** / **Open** buttons in the panel.

Copied format:

```markdown
> annotation text

<<assets/example.pdf/20261211210000-abc1234>>
```

## Data and APIs

- PDF list: `/api/file/readDir` under `data/assets`.
- Annotations: `/api/asset/getFileAnnotation` with `<pdf>.sya`; the plugin never writes annotation files.
- Open: `openTab({pdf: {path, page, id}})`.
- Capture/note: `/api/block/appendBlock` appends to the configured target document.
- Setting: `data/storage/petal/pdf-annotations/settings.json`.

## Limitations

- Does not edit PDF files, outlines, or pages.
- Does not scan Markdown links with `page/selection/color` parameters or render backlink highlights.
- Auto capture only detects annotations created while the plugin is loaded and the PDF viewer adds its annotation element; annotations created externally are not captured.
- Only scans `data/assets` (max depth 4, max 500 PDFs) and loads at most 5000 annotations.
- Desktop / browser-desktop only.
- Requires SiYuan 3.9.0+.

## Attribution

Feature inspiration: Obsidian PDF++ (MIT). This is an independent SiYuan implementation based on SiYuan's own annotation APIs; it does not include PDF++ code.
