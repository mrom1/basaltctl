# basaltctl

A portable Windows control app for the [Basalt](https://github.com/jesdga95/basalt) local inference engine. One
exe, one settings file next to it, and Basalt's own look. An unofficial companion, not part of the Basalt project.
(It was called BasaltDeck at first; its settings and folders are carried over on first start.)

| Page | What it does |
|---|---|
| **Server** | Start, stop, restart a profile; live GPU power, VRAM, load, temperature; Basalt's own console page embedded; the console log, previous runs with their logs, and VRAM per program. Failed starts are explained in plain language. A Basalt started outside the app is detected and can be stopped. |
| **Profiles** | Named configurations (model, context, KV format, slots, VRAM reserve, conversation cache, n-gram table on SSD or in RAM, images, idle unload, port, network access, extra flags) with a live preview of the Basalt config they write. Starter "Full speed" and "Shared GPU" profiles per model; import of an existing `basalt_config.json`; benchmarks per profile with history. |
| **Models** | Add a model from a Hugging Face link (parallel, resumable download, checked against the published SHA-256); add a single file or a folder; the `.basalt` files found, their size and users; checksum verification; a Hugging Face update check. |
| **Checks** | GPU and driver, CUDA DLLs, the Python environment, port, model file, VRAM, RAM, FFmpeg, with one-click fixes for the `.venv` and FFmpeg. |
| **Updates** | Basalt releases with notes; update (or install any release), keeping `.venv`, configs and models; one-click rollback. |
| **Energy** | Power while Basalt runs, kWh and cost per day / week / month, energy per million tokens, and what the same tokens would cost at API prices. |
| **Clients** | Ready-to-paste settings for Claude Code, Hermes and OpenAI-compatible clients, and a test request. |
| **Settings** | Basalt folder, tray and autostart, the crash watchdog, GPU handoff (Basalt stops or switches to a lighter profile while listed programs such as a game or Unreal run), the network API key. |

Plan and status: [PLAN.md](PLAN.md). What was checked against the real Basalt and this machine: [docs/verified.md](docs/verified.md).

## Use

Put `basaltctl-<version>-portable.exe` anywhere and start it. It asks for the Basalt folder (the extracted
release, holding `bin\basalt.exe`), then for a profile. Its settings go to `basaltctl.json` next to the exe.

## Develop

```powershell
npm install
node node_modules/electron/install.js   # Electron's binary; npm 11 does not fetch it on install
npm run dev        # hot-reloading dev run; settings go to .dev-data\basaltctl.json
npm test           # unit tests
npm run typecheck
npm run dist       # dist\basaltctl-<version>-portable.exe
```

End-to-end checks drive the running app over the DevTools protocol:

```powershell
npm run build
node_modules\electron\dist\electron.exe . --remote-debugging-port=9333
node tests/e2e/cdp.mjs eval "window.api.serverState()"
node tests/e2e/cdp.mjs nav Energy
node tests/e2e/cdp.mjs shot energy.png
```

## Credits

Basalt's mark, colours and the Geist fonts come from Basalt (MIT). Geist is under the SIL Open Font License
(`src/renderer/src/assets/fonts/OFL.txt`).
