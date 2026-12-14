# basaltctl — plan

A portable Windows desktop app that manages the [Basalt](https://github.com/jesdga95/basalt) local inference
engine: profiles per model and use, start/stop, Basalt updates, an energy and cost meter, and client setup.

## Principles

1. **One exe.** The user copies a single portable exe and nothing else. Settings are one JSON file next to the
   exe (`basaltctl.json`); an exe cannot rewrite itself while it runs. History that grows (energy, stats) is
   aggregated per hour so the file stays small. See `src/main/paths.ts`.
2. **Don't rebuild Basalt's web UI.** Basalt's own page (console, slots, hardware, logs, requests monitor, chat,
   benchmark, pricing) is thorough. basaltctl embeds it and only adds what the page cannot do because it exists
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

## Where things are

| Area | Main process | Page |
|---|---|---|
| Settings file | `paths.ts`, `settingsStore.ts`, `shared/settings.ts` | Settings |
| Profiles → Basalt config | `profiles.ts` | Profiles |
| Server process, readiness, failures, watchdog | `server.ts`, `exitReasons.ts`, `util/net.ts` | Server |
| Embedded Basalt page | `view.ts` (a `WebContentsView` in its own session) | Server → Basalt page |
| GPU readings, VRAM per program | `gpu.ts` | Server |
| Startup checks and fixes | `checks.ts`, `fixes.ts` | Checks |
| Basalt updates and rollback | `updates.ts`, `util/download.ts` | Updates |
| Energy and cost | `energy.ts` | Energy |
| Client settings and test request | `clients.ts` | Clients |
| Model files, checksums, HF updates | `models.ts` | Models |
| Benchmarks | `bench.ts` | Profiles → Benchmark |
| GPU handoff | `makeRoom.ts` | Settings |
| Hugging Face downloads | `hf.ts`, `util/parallelDownload.ts`, `models.ts` | Models → Add model |
| Finding and installing Basalt, cuBLAS, VC++ runtime, model suggestions | `install.ts`, `fixes.ts` | Setup |
| Setup, tour, guide | — | `Setup.tsx`, `Tour.tsx`, `GuidePage.tsx` (? menu) |
| Tray, close to tray, start with Windows | `tray.ts`, `ipc.ts` | Settings |

## Milestones

### M0 — Scaffold ✅
Shell with Basalt's look, settings file next to the exe (BOM-tolerant, moved aside when invalid), Basalt folder
check, portable exe build.

### M1 — Profiles ✅
- A profile is one Basalt model entry plus server settings; extra engine flags go through as given.
- Each start writes a config for **one** profile to `<basalt>\basaltctl\<profile id>.json` (Basalt refuses two
  entries sharing a pack). The path is stable because Basalt keeps lifetime token totals next to the config.
- UTF-8 without BOM. Starter profiles (Full speed, Gaming) per pack; import of existing v2 configs; live preview
  of the generated config.

### M2 — Server ✅
- Start/stop/restart; stop ends the process tree. Readiness from `/health` (`loaded`, `percent`).
- Failures explained in plain language from the exit code and the log (missing CUDA DLLs, refused config with
  Basalt's specific reason, out of memory, port in use, engine crash).
- Basalt's page embedded when ready; console log; the last 5 runs with their logs; VRAM per program.
- A Basalt the app did not start is detected ("running outside basaltctl"), shown, and can be stopped.
- Closing the app stops the server.

### M3 — Startup checks ✅
Basalt runs, GPU and driver (Blackwell, R580+), CUDA 13 DLLs on PATH (with a hint when CUDA is installed but not
on PATH), `.venv` against `requirements.txt` versions, port, model file, free VRAM and RAM, FFmpeg. One-click
fixes: create/update the `.venv`, download FFmpeg (BtbN shared build) into `bin`.

### M4 — Basalt updates ✅
Releases from GitHub with notes; install any release (newer or older); swap of the release's top-level items on
one volume with undo on failure; `.venv`, `basaltctl` and models never touched; previous version kept for
rollback (rollback is itself undoable); `pip install` when `requirements.txt` changed; warning flag when the pack
format changelog changed. A running server is stopped and started again around it.

### M5 — Energy and cost ✅
GPU power from one long-running `nvidia-smi -lms 1000`, integrated per hour while Basalt runs, plus fixed
rest-of-PC watts; tokens from `/metrics` totals (deltas, restart-safe). Today / 7 days / month / all time, 30-day
chart, kWh per million tokens (after 10k tokens), the same tokens at API prices.

### M6 — Clients ✅
Endpoint details; ready-to-paste settings for Claude Code (PowerShell env vars), Hermes (`providers:` block of
its config.yaml), OpenAI-compatible clients; a streamed test request with time to first token and speed. Network
addresses when the profile allows network access.

### Phase 2 ✅ (first versions)
- GPU handoff (named in `shared/branding.ts`; settings key `makeRoom`): listed executables (polled every 10 s);
  stop Basalt or switch to a lighter profile, restore after. Fullscreen detection is not done (needs native code).
- Add model from Hugging Face: link parsing, pack choice, parallel resumable download, SHA-256 check, optional
  starter profiles; add a single file or a folder. Unfinished downloads are recorded in the settings
  (`models.downloads`) and listed on the Models page and in the setup with Pause, Resume and Discard,
  independent of the Add model form, so they survive page changes, restarts and crashes.
- Logs and diagnostics (`src/main/diag`, [docs/diagnostics.md](docs/diagnostics.md)): a filtered local log for
  everyone; Help → Report a problem (shown in full, then saved as a file to attach to an issue or send); diagnostics to
  Axiom only after pasting an Ed25519-signed code and confirming, per PC, until the code ends or is turned off.
  One public build; testers get preview versions through GitHub pre-releases (Settings → Include preview versions).
- Watchdog: restart after a crash (3 per 10 min), Windows notifications.
- Usage history across restarts: part of the energy history (tokens and requests per hour).
- Benchmarks per profile with history (basalt-bench, server stopped around it).
- Model library: packs with size, users, checksum verify against the `hf download` record, Hugging Face update
  check (compares the LFS SHA-256 on the main branch).
- Network access per profile with a generated API key passed via `--api-key-file`.
- Tray icon with start/stop, close to tray, start with Windows (packaged exe), start the active profile on launch.

### Setup, tour, guide ✅
- First-run setup (opens by itself until finished or skipped; again from the ? menu): find or install Basalt,
  requirements with fixes (cuBLAS from NVIDIA's wheels, portable Python and `.venv`, VC++ runtime, driver link),
  model from the PC or Basalt's README list, starter profiles, start.
- Tour: each page's title-bar button in a spotlight with a short explanation.
- Guide page: concepts, every profile setting, failures and what to do, where things are stored.

## Next ideas
- Render release notes as Markdown.
- Fullscreen-app detection for GPU handoff.
- Per-profile energy split.

## Known trade-offs
- The portable exe (≈106 MB) unpacks itself to `%TEMP%` on every start, which adds a few seconds. Accepted for
  the one-file requirement.
- The exe is unsigned; SmartScreen may warn on first run.
- The renderer bundle includes zod (≈850 kB JS); irrelevant for a local desktop app.
