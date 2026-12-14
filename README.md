# basaltctl

A Windows control app for the [Basalt](https://github.com/jesdga95/basalt) local inference engine: one portable
exe, one settings file, and Basalt's own look. An unofficial companion, not part of the Basalt project.
Windows 10/11 x64 with an NVIDIA Blackwell GPU (RTX 50-series), as Basalt itself needs.
(It was called BasaltDeck at first; its settings and folders are carried over on first start.)

| Page | What it does |
|---|---|
| **Server** | Start, stop, restart a profile; live GPU power, VRAM, load, temperature; Basalt's own console page embedded; the console log, previous runs with their logs, and VRAM per program. Failed starts are explained in plain language. A Basalt started outside the app is detected and can be stopped. |
| **Profiles** | Named configurations (model, context, KV format, slots, VRAM reserve, conversation cache, n-gram table on SSD or in RAM, images, idle unload, port, network access, extra flags) with a live preview of the Basalt config they write. Starter "Full speed" and "Shared GPU" profiles per model; import of an existing `basalt_config.json`; benchmarks per profile with history. |
| **Models** | Add a model from a Hugging Face link (parallel, resumable download, checked against the published SHA-256; unfinished downloads stay listed with Pause, Resume and Discard); add a single file or a folder; the `.basalt` files found, their size and users; checksum verification; a Hugging Face update check. |
| **Checks** | GPU and driver, CUDA DLLs, the Python environment, port, model file, VRAM, RAM, FFmpeg, with one-click fixes for the `.venv` and FFmpeg. |
| **Updates** | New basaltctl versions from this repository's releases (download, verify, restart). Basalt releases with notes; update (or install any release), keeping `.venv`, configs and models; one-click rollback. |
| **Energy** | Power while Basalt runs, kWh and cost per day / week / month, energy per million tokens, and what the same tokens would cost at API prices. |
| **Clients** | Ready-to-paste settings for Claude Code, Hermes and OpenAI-compatible clients, and a test request. |
| **Settings** | Basalt folder, tray and autostart, the crash watchdog, GPU handoff (Basalt stops or switches to a lighter profile while listed programs such as a game or Unreal run), the network API key. |

Plan and status: [PLAN.md](PLAN.md). What was checked against the real Basalt and this machine: [docs/verified.md](docs/verified.md).

## Use

Put `basaltctl-<version>-portable.exe` anywhere and start it. On the first start a setup walks through:

1. **Basalt:** finds an existing install (beside the app, in the usual folders on each drive, in Downloads, or a
   running one), or installs the latest release from GitHub into a folder you choose (default: beside the app's
   folder, e.g. `C:\Apps\basaltctl` → `C:\Apps\basalt`).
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
swaps it in and starts again, with a running profile resumed.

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
node tests/e2e/cdp.mjs shot energy.png
```

Dev runs keep Electron's own data in `%APPDATA%\basaltctl-dev`, apart from the installed app.

## Release

```powershell
npm version patch --no-git-tag-version          # or minor / major; commit the bump on main
powershell -ExecutionPolicy Bypass -File tools\release.ps1 [-NotesFile notes.md]
```

The script tests, builds `dist\basaltctl-<version>-portable.exe`, tags and pushes, and creates the GitHub release
with the exe (`gh` must be logged in). Running copies pick it up from the release. The update path can be tried
without publishing: `BASALTCTL_UPDATE_API=http://127.0.0.1:<port>` points the app at a local stand-in for the
GitHub API (see `docs/verified.md`).

## Credits

Basalt's mark, colours and the Geist fonts come from Basalt (MIT). Geist is under the SIL Open Font License
(`src/renderer/src/assets/fonts/OFL.txt`).
