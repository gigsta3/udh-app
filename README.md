# Ultimate Database Hunter (script-free)

The full original app (SAJ Project Dossier, Global Parts Catalog, Nameplate & Photo Gallery, Substitute Lineage,
Add Part page, Project Overview / As-Built PDF hub, unit specs, photo paste with Ctrl+V, Copy/Export for Excel,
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

Nothing is uploaded anywhere. Your data stays in your folder. A safety copy of the database (`data/database.backup.json`)
is taken before the first save of each session.

## Notes
- Single user (this PC). The old LAN/"Share Link" server is gone by design.
- **Import Route Chart** (top right) replaces `import_route_chart.ps1`: pick the Route Chart `.xlsx/.xlsm`.
- **Open PDFs at a page (optional):** on the Project Overview page, type a page number when attaching an As-Built PDF (or use *Set page* later); on a part's *Details*, set the datasheet page. Leave it empty for a normal open at page 1.
- `data/` is git-ignored so private data is never pushed to the public repo.
