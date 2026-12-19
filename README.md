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
1. Download this branch as a ZIP (Code -> Download ZIP) and extract it anywhere, **or** open the GitHub Pages address if you host it.
2. Open `index.html` in **Microsoft Edge or Google Chrome**.
3. First time only: click **Select folder** and pick your `ULTIMATE DATABASE HUNTER` folder (the one that contains `data`).
   Next time the app reconnects by itself (the browser may ask for one click to allow access again).
4. Use it exactly like before. Click the folder badge at the top right to switch folders.

Nothing is uploaded anywhere. Your data stays in your folder. A safety copy of the database (`data/database.backup.json`)
is taken before the first save of each session.

## Notes
- Single user (this PC). The old LAN/"Share Link" server is gone by design.
- **Import Route Chart** (top right) replaces `import_route_chart.ps1`: pick the Route Chart `.xlsx/.xlsm`.
- `data/` is git-ignored so private data is never pushed to the public repo.
