# basaltctl

A Windows control app for the [Basalt](https://github.com/jesdga95/basalt) local inference engine: one portable
exe, one settings file, and Basalt's own look. An unofficial companion, not part of the Basalt project.
Windows 10/11 x64 with an NVIDIA Blackwell GPU (RTX 50-series), as Basalt itself needs.
(It was called BasaltDeck at first; its settings and folders are carried over on first start.)

| Page | What it does |
|---|---|
| **Server** | Start, stop, restart a profile; live GPU power, VRAM, load, temperature; Basalt's own console page embedded; the console log, previous runs with their logs, and VRAM per program. Failed starts are explained in plain language. A Basalt started outside the app is detected and can be stopped. |
| **Profiles** | Named configurations (model, context, KV format, slots, VRAM reserve, conversation cache, n-gram table disabled, on SSD or in RAM, images, idle unload, port, network access, extra flags) with a live preview of the Basalt config they write. Starter "Full speed" and "Shared GPU" profiles per model; import of an existing `basalt_config.json`; benchmarks per profile with history. |
| **Models** | Add a model from a Hugging Face link (parallel, resumable download, checked against the published SHA-256; unfinished downloads stay listed with Pause, Resume and Discard); add a single file or a folder; the `.basalt` files found, their size and users; checksum verification; a Hugging Face update check. |
| **Checks** | GPU and driver, CUDA DLLs, the Python environment, port, model file, VRAM, RAM, FFmpeg, with one-click fixes for the `.venv` and FFmpeg. |
| **Updates** | New basaltctl versions from this repository's releases (download, verify, restart). Basalt releases with notes; update (or install any release), keeping `.venv`, configs and models; one-click rollback. |
| **Energy** | Power while Basalt runs, kWh and cost per day / week / month, energy per million tokens, and what the same tokens would cost at API prices. A history chart (30 days or 12 months; click a month for its days, a day for its hours) of energy, cost, tokens or running time, with a table of each period. |
| **Clients** | Ready-to-paste settings for Claude Code, Codex, Hermes and OpenAI-compatible clients, and a test request. |
| **Settings** | Basalt folder, tray and autostart, the crash watchdog, GPU handoff (while another program needs the GPU, Basalt leaves room, runs lighter or pauses, as little as needed), the network API key, preview versions, logs and diagnostics. |

What was checked against a real Basalt install: [docs/verified.md](docs/verified.md).

## Use

Put `basaltctl-<version>-portable.exe` anywhere and start it. On the first start a setup walks through:

1. **Basalt:** finds an existing install (beside the app, in the usual folders on each drive, in Downloads, or a
   running one), or installs the latest release from GitHub into a folder you choose (default: beside the app's
   folder, e.g. `D:\Tools\basaltctl` → `D:\Tools\basalt`).
2. **Requirements:** checks the GPU and driver and installs what is missing. The CUDA libraries Basalt loads
   (cuBLAS) come from NVIDIA's own wheels on PyPI into Basalt's `bin` folder, so the CUDA toolkit is not needed;
   Python is a portable copy in `<Basalt>\python` with the `.venv` made from it. Only the Visual C++ runtime installs
   system-wide (one Windows prompt). The NVIDIA driver has to come from nvidia.com.
3. **Model:** one already on the PC, or one of the models Basalt's own README lists, downloaded from Hugging Face.
4. **Profiles:** "Full speed" and "Shared GPU" for that model.

A tour and a guide are behind the **?** in the title bar.

**Where things are.** Settings, profiles and energy history: `%APPDATA%\basaltctl\basaltctl.json`. Portable mode: a
`basaltctl.json` next to the exe is used instead, so exe and settings can travel together. Everything Basalt
needs (configs per profile, models by default, `.venv`, portable Python, CUDA libraries) stays in the Basalt folder.

**Updating basaltctl.** It looks for new releases here on start (Settings can turn that off); Updates downloads the
new exe next to the old one, checks it against the SHA-256 GitHub publishes for the release file, and on restart
swaps it in and starts again, with a running profile resumed. Testers can include preview versions (GitHub
pre-releases) in Settings; the final version follows them by itself.

**Logs and privacy.** basaltctl keeps a log on this PC (`%APPDATA%\basaltctl\logs`) with keys, tokens, your user
name in paths, e-mail and network addresses removed; prompts and replies are never logged. Nothing is sent anywhere
unless you choose to: **Report a problem** (behind the **?**) collects a report, shows all of it, and saves it as a
file you can attach to an issue you open on this repository's issues page, or send some other way. Testers can turn on **diagnostics** with a signed code from the
developer: detailed logs then go to the developer's log store until the code ends or they turn it off, with a local
copy of everything sent. Details, the event list and how codes work: [docs/diagnostics.md](docs/diagnostics.md).

## Develop

```powershell
npm install
node node_modules/electron/install.js   # Electron's binary; npm 11 does not fetch it on install
npm run dev        # hot-reloading dev run; settings go to .dev-data\basaltctl.json
npm test           # unit tests
npm run typecheck
npm run dist       # dist\basaltctl-<version>-portable.exe
```

End-to-end checks drive the running app over the DevTools protocol. `--offscreen` opens a real window outside
every monitor (no focus, no taskbar button), `--user-data` gives the run its own instance lock beside a running
basaltctl, and `--settings` its own settings file:

```powershell
npm run build
node_modules\electron\dist\electron.exe . --offscreen --user-data=%TEMP%\bctl-e2e\ud --settings=%TEMP%\bctl-e2e\basaltctl.json --remote-debugging-port=9336
$env:CDP_PORT = '9336'
node tests/e2e/cdp.mjs eval "window.api.serverState()"
node tests/e2e/cdp.mjs click Start          # buttons and labels by their text; inside the setup or tour when open
node tests/e2e/cdp.mjs nav Energy
node tests/e2e/cdp.mjs mouse ".nav button" Models   # a real mouse click: hits whatever is on top there
node tests/e2e/cdp.mjs shot energy.png
```

Dev runs keep Electron's own data in `%APPDATA%\basaltctl-dev`, apart from the installed app.

**Ground rules.**
- Don't rebuild Basalt's web UI: it is embedded, and basaltctl only adds what the page cannot do (it exists only
  while the server runs) or what lies outside the server: files, processes, updates, the machine.
- Look like Basalt: colours and fonts are copied from Basalt's `serve/web/app.css` (`src/renderer/src/styles/tokens.css`).
- Verify against reality: whatever depends on Basalt's behaviour goes into `docs/verified.md` with how it was
  checked, and is checked again when Basalt changes.
- The renderer is a view: it reaches the system only through `window.api` (`src/shared/ipc.ts`). The main process
  never starts programs through a shell, only with argument arrays.

**Where the code is** (`src/main`, pages in `src/renderer/src/features`):

| Area | Main process |
|---|---|
| Settings file and its location | `paths.ts`, `settingsStore.ts`, `shared/settings.ts`, `legacy.ts` |
| Profiles → Basalt config | `profiles.ts` |
| Server, readiness, failures, watchdog | `server.ts`, `exitReasons.ts`, `util/net.ts` |
| Embedded Basalt page | `view.ts` |
| GPU readings, VRAM per program, GPU handoff | `gpu.ts`, `makeRoom.ts` |
| Checks, fixes, installing Basalt and its requirements | `checks.ts`, `fixes.ts`, `install.ts` |
| Basalt updates, basaltctl's own updates | `updates.ts`, `selfUpdate.ts` |
| Energy | `energy.ts`, `shared/energyView.ts` |
| Clients, models, Hugging Face downloads, benchmarks | `clients.ts`, `models.ts`, `hf.ts`, `util/parallelDownload.ts`, `bench.ts` |
| Logs, reports, diagnostics | `diag/` |
| Tray, autostart | `tray.ts`, `ipc.ts` |

## Release

```powershell
npm version patch --no-git-tag-version          # or minor / major; commit the bump on main
powershell -ExecutionPolicy Bypass -File tools\release.ps1 [-NotesFile notes.md]
```

A version with a suffix (`npm version 0.2.0-preview.1 --no-git-tag-version`) is published as a pre-release, offered
only to copies with preview versions on. Diagnostics codes for testers: `node tools/diag-code.mjs` (see
[docs/diagnostics.md](docs/diagnostics.md)).

The script tests, builds `dist\basaltctl-<version>-portable.exe`, runs the update test, tags and pushes, and creates
the GitHub release with the exe (`gh` must be logged in). Running copies pick it up from the release.

The update test, `node tools/update-test.mjs` (a few minutes, nothing leaves the PC): every published version, run
hidden in its own folder, updates itself to the build in `dist\` from a local stand-in for GitHub's releases API
(`BASALTCTL_UPDATE_API`); then the folder must hold just the exe under the right name, running the new version. An
update is carried out by the old version's helper, so only the published exes show what users get.

## Known trade-offs

- The portable exe (about 106 MB) unpacks itself to `%TEMP%` on every start, which takes a few seconds: the price
  of a single file.
- The exe is not code-signed, so Windows SmartScreen may warn on the first start.
- GPU handoff watches a list of programs; it does not notice fullscreen apps by itself (that would need native code).

## Credits

Basalt's mark, colours and the Geist fonts come from Basalt (MIT). Geist is under the SIL Open Font License
(`src/renderer/src/assets/fonts/OFL.txt`).
