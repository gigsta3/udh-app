# Ultimate Database Hunter (script-free)

The full original app (SAJ Project Dossier, Global Parts Catalog, Nameplate & Photo Gallery, Substitute Lineage,
Add Part page, Project Overview / As-Built PDF hub, unit specs, photo paste with Ctrl+V,
datasheet PDF links) with **no `.bat`, `.cmd`, `.ps1`, `.py` or `.vbs` and no server**.

It is plain HTML/CSS/JavaScript. The old server's job is done inside the browser (`static/udh_backend.js`),
which reads and writes your existing files directly:

```
<your ULTIMATE DATABASE HUNTER folder>/data/database.json
<your ULTIMATE DATABASE HUNTER folder>/data/media/...
```

## Use
1. Open the GitHub Pages address of this repo (https://gigsta3.github.io/udh-app/) in **Microsoft Edge or Google Chrome**. (Or download the ZIP and open `index.html`.)
2. The site only contains the app. Your data never leaves your PC.
3. First time only: click **Select folder** and pick your `ULTIMATE DATABASE HUNTER` folder (the one that contains `data`).
   Next time the app reconnects by itself (the browser may ask for one click to allow access again).
4. Use it exactly like before. Click the folder badge at the top right to switch folders.

Nothing is uploaded anywhere. Your data stays in your folder. 

## Backups
- Every save is read back and checked, then copied to `data/database.backup.json` (the "last save").
- Each time a page opens, `database.json` is compared with that last save. If it is missing, empty, damaged, much smaller or older,
  the app shows what differs and asks what to do. It never starts with an empty database on its own.
- Dated copies go to `data/backups/`: one on the first open of each day, one at most every 10 minutes while saving, and one before
  any big change or restore. The 10 newest are kept, plus the last copy of each of the 30 most recent days that have one.
- **Backups** (top right of the main page) lists all copies and how they differ, and can restore or download one.
- Photos and PDFs in `data/media` are not part of these copies. Copy the whole `data` folder elsewhere now and then.

## Notes
- Single user (this PC). The old LAN/"Share Link" server is gone by design.
- **Open PDFs at a page (optional):** on the Project Overview page, type a page number when attaching an As-Built PDF (or use *Set page* later); on a part's *Details*, set the datasheet page. Leave it empty and the viewer finds the part by itself.
- `data/` is git-ignored so private data is never pushed to the public repo.

## Search tips (all search boxes)
- Dashes, spaces and case are ignored: `YA304C93001` finds `YA304C930-01`.
- The first 1-2 characters of a drawing number may differ: `XX118A708G01L02` finds `YA118A708G01L02` (the rest must match exactly).
- `|` requires several terms (all must match): `YS* | DOR-545A`.
- `"quotes"` = exact match (`"YA328C586-10"` will not match `YA328C586-100`). `*` and `?` are wildcards.

## PDF viewer with part highlighting
- A part's datasheet link opens the app's own viewer in a new tab, finds the part number and highlights its table row.
  If the datasheet lists a shorter form (`YA118A708G01` for `YA118A708G01L02`) the viewer says so and shows a dashed frame.
- **Highlight by hand**: click a table row, or drag a box. It is remembered per part and per PDF (`pdf_marks` in `database.json`),
  so one PDF can serve many parts. Use this for scanned PDFs, which have no text to search.
- As-Built PDFs: choose a part at the top, or start from *Details* > *Find this part in the As-Built PDFs*.
- **Change datasheet** (part *Details*, or in the viewer): link another PDF from `data/media/datasheets`, upload a new one, or remove the link,
  for one part or for every part with the same drawing number. The old PDF stays in the folder.
- Highlights are drawn on screen only. The PDF files are never changed. *Browser viewer* opens the same page in Edge's own viewer.
- Ctrl + mouse wheel zooms the document only. Text can be selected; copying it follows the PDF's own protection settings.
- Uses PDF.js (Mozilla, Apache-2.0), stored in `static/pdfjs/`. Nothing is loaded from other sites.

## Other features
- **Edit Part** (pencil button, or *Details* > *Edit Part*): change the name, part #, SAP#, price, category and specifications, and the unit,
  quantity and remarks for that project. It warns when the number already belongs to another part.
- **Parts & Alternatives** tab: encode a part and its forward alternatives as a web (A -> B, C -> D -> E).
- **Duplicate guard**: Add Part warns if the part # / SAP# already exists; the catalog has a "Possible duplicates" report.
- Long lists render 100 rows at a time while you scroll. Click a part # or SAP# to copy it. Materials List columns are click-to-sort.
- Safety check: a save that would shrink the database sharply (e.g. an empty file from a sync glitch) asks first.
