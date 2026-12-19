# Project Directives: Ultimate Database Hunter

## Core Standing Rules:
1. **Boost / Ultracode OFF (Swarming Preferred)**: Ultracode (`boost-up`) is turned OFF by default. Do not announce `[Ultracode Mode: ACTIVE]`; utilize `/swarm` when invoked by the user for multi-agent work.
2. **Zero Scripts, Zero Server**: IT prohibits running scripts. Never add or reintroduce `.bat`, `.cmd`, `.ps1`, `.psm1`, `.py`, `.vbs` or any other launcher/server. The app is plain HTML + CSS + JavaScript that runs inside Edge/Chrome only. The browser-side backend lives in `static/udh_backend.js` (it answers the old `/api/...` calls in the browser and reads/writes the data folder through the File System Access API).
3. **Pacing**: Implement changes step-by-step, slow and steady. Verify each phase thoroughly before moving forward.
4. **Data Isolation**: Primary data lives in the user's local `data/database.json` and `data/media/`. These are NEVER committed to this (public) repository (see `.gitignore`). No writes to external production files.
5. **Feature parity**: The original PowerShell-era app is the reference. Keep the page structure (`index.html`, `add_part.html`, `project_overview.html`) and the `/api/...` contract; add features by extending `static/udh_backend.js`, not by removing UI.
