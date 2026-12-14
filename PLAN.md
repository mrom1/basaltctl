# BasaltDeck — plan

A portable Windows desktop app that manages the [Basalt](https://github.com/jesdga95/basalt) local inference
engine: profiles per model and use, start/stop, Basalt updates, an energy and cost meter, and client setup.

## Principles

1. **One exe.** The user copies a single portable exe and nothing else. Settings are one JSON file next to the
   exe (`BasaltDeck.json`); an exe cannot rewrite itself while it runs. History that grows (energy, stats) is
   aggregated per hour so the file stays small. See `src/main/paths.ts`.
2. **Don't rebuild Basalt's web UI.** Basalt's own page (console, slots, hardware, logs, requests monitor, chat,
   benchmark, pricing) is thorough. BasaltDeck embeds it and only adds what the page cannot do because it exists
   only while the server runs, or because it is outside the server (files, processes, updates, the machine).
3. **Look like Basalt.** Tokens and fonts are copied from Basalt's `serve/web/app.css`
   (`src/renderer/src/styles/tokens.css`). Reference screenshots of the page: `docs/basalt-ui/`.
4. **Verify against reality.** Anything that depends on Basalt's behaviour goes in `docs/verified.md` with how it
   was checked. Basalt changes quickly (0.1 to 0.7 in months); re-check on updates.
5. **The renderer is a view.** It reaches the system only through `window.api` (`src/shared/ipc.ts`). The main
   process never spawns with a shell; argv arrays only.

## Stack

Electron + electron-vite, React, TypeScript, plain CSS (Basalt's tokens), zod for the settings file, vitest,
electron-builder `portable` target.

## Milestones

### M0 — Scaffold ✅
Shell with Basalt's look (title bar with native caption buttons, nav, status bar), settings file next to the exe
with BOM-tolerant reading and move-aside on corruption, Basalt folder picker with `basalt.exe --version` check,
portable exe build. Tests: settings location, settings store.

### M1 — Profiles
- A profile = one Basalt model entry plus server settings: pack path, alias, `kv`, `max-context`, `max-running`,
  `vram-reserve-mib`, `ple-io`, `vision`, `conversation-cache-mib`, `idle-unload`, port, plus free-form extra flags.
- Several profiles may use the same pack (gaming / full speed). Basalt refuses two entries sharing a pack in one
  config ("two entries sharing a cache directory"), so each start writes a config for **one** profile.
- Configs are written UTF-8 **without BOM** (Basalt exits with "Unexpected UTF-8 BOM" otherwise).
- Built-in starter profiles for the Unbound Q8 pack: *Full* and *Gaming* (values from the 2026-12-14 benchmarks in
  `docs/verified.md`).
- Validate values against the model's limits where known (Qwen4-35B-A3B: context ≤ 1,048,576; `max-running` 1–64).

### M2 — Server
- Start/stop/restart with the selected profile (`bin\basalt.exe serve --config <generated>`), from the Basalt
  folder. Stop kills the process tree (the Python server and the engine).
- Readiness: poll `/health` until `loaded`; while loading show `load.percent`.
- If the process exits before ready, show the captured console output and the exit code, with known codes
  explained (`-1073741515` = CUDA DLLs missing; exit 2 = config rejected).
- When ready, embed Basalt's page (`http://127.0.0.1:<port>/`) in a `WebContentsView` below the title bar.
- Keep the last N runs' console logs.

### M3 — Startup checks
Before a start, and on a Check button: NVIDIA driver ≥ R580 (`nvidia-smi`), GPU compute capability 12.x,
`cudart64_13.dll` and `cublas64_13.dll` on PATH, `.venv` present with `requirements.txt` installed, port free,
pack file exists (optional SHA-256 against the repo's list), free VRAM and RAM against the profile's needs,
FFmpeg for video (optional, offer download of a shared build).

### M4 — Basalt updates
- Check `https://api.github.com/repos/jesdga95/basalt/releases/latest`; show the release's changelog.
- Update: download `basalt-vX.Y.Z-windows-x64.zip`, extract to a staging folder, swap `bin`, `serve`, `tools`,
  `data`, `docs`, `requirements.txt`, licences. Keep `.venv`, configs and model folders. Re-run
  `pip install -r requirements.txt` when it changed.
- Keep the previous version for one-click rollback.
- Warn when `docs/basalt-file-changelog.md` changed (packs may need re-downloading).
- The server must be stopped for the swap.

### M5 — Energy and cost
- Sample GPU power (`nvidia-smi --query-gpu=power.draw`) once a second while Basalt runs; aggregate per hour.
- Settings: price per kWh, currency, "rest of system" watts added while Basalt runs (GPU power excludes CPU/RAM).
- Show kWh and cost per day/week/month, Wh per 1M generated tokens (tokens from `/metrics` `totals`), and the API-
  price equivalent from Basalt's own pricing settings.
- Caveat in the UI: a game on the same GPU is counted too.

### M6 — Clients
Copyable settings for Claude Code (`ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_MODEL`,
`ANTHROPIC_DEFAULT_HAIKU_MODEL`), Hermes, Pi and Open WebUI (OpenAI base URL `http://127.0.0.1:<port>/v1`), and a
Test button that sends one short request and shows the reply, time to first token and speed.

### Phase 2
- Automatic gaming mode: detect configured game processes or any fullscreen app; switch to a lighter profile or
  unload, and back afterwards.
- Watchdog: restart on crash; Windows notifications for crashes and failed starts.
- Stats history across restarts (tokens, requests, speed per day).
- Benchmark history: `basalt-bench` per profile, results kept for comparing settings and Basalt versions.
- Model library: `.basalt` files with size and checksum state; Hugging Face revision check for newer packs.
- Network access: listen on the LAN with an auto-generated API key (Basalt refuses `0.0.0.0` without one).
- Tray icon, start with Windows.

## Known trade-offs
- The portable exe (≈106 MB) unpacks itself to `%TEMP%` on every start, which adds a few seconds. Accepted for
  the one-file requirement.
- The exe is unsigned; SmartScreen may warn on first run.
