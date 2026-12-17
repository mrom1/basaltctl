# Verified findings

Facts about Basalt and Windows that the app relies on, with how they were checked. Basalt v0.7.3 (Windows
x64 release), RTX 5090 32 GB, 64 GB RAM, driver 617.42, CUDA 13.2, Windows 10 IoT Enterprise LTSC 2021.

## Basalt

- **Config files must not start with a UTF-8 BOM.** `basalt serve --config` exits with code 2 and
  `--config: not valid JSON: Unexpected UTF-8 BOM`. Windows PowerShell 5.1's `Out-File -Encoding utf8` writes one.
  (Hit for real on 2026-12-14.)
- **The `.venv` goes in the Basalt folder.** `basalt serve` uses `<basalt>\.venv` when present
  (`docs/platforms.md`). Created with `py -3.12 -m venv .venv` + `pip install -r requirements.txt`.
- **Missing CUDA DLLs:** `basalt.exe` exits silently with `-1073741515` (0xC0000135) when cudart/cuBLAS 13 are not
  on PATH (`docs/platforms.md`). With CUDA 13.2's `bin\x64` on PATH, `basalt.exe --version` prints `v0.7.3`.
- **One pack, one entry per config.** Two entries sharing a cache directory (the same pack) stop the start
  (`docs/configuration/models.md`).
- **Readiness:** `GET /health` returns JSON with `loaded: true` once weights are in. Load of the Qwen4-35B-A3B Q8 pack:
  ~19 s.
- **Pages:** `/` (console with Requests/Slots/Hardware/Logs tabs, `#tab=req|slots|hw|logs`), `/api-monitor`
  (request inspector). Chat is a panel opened from the top bar. Pricing ("what these tokens would cost at API
  prices") is in the `…` menu.
- **JSON endpoints:** `/v1/status`, `/metrics` (JSON; Prometheus with `?format=prometheus`), `/slots`,
  `/v1/models`, `/api/state/stream` (SSE), `/api/logs/stream` (SSE).
- **Energy:** Basalt exposes GPU power only live (`/metrics` `history.gpus[].power`, 60 s) and as
  `basalt_gpu_power_watts`; nothing accumulates. basaltctl must sample and store it itself.
- **`vram-elastic` is Flash-Next only**; for Qwen4 the VRAM reserve is fixed at start.
- **`idle-sleep` is Linux only**; `idle-unload` works on Windows.

## Performance (Qwen4-35B-A3B Q8_0 pack, `Qwen4-35B-A3B-NVFP4-PLE-Q8_0.basalt`)

`basalt-bench -r 2`, tok/s, GPU otherwise idle:

| Settings | conv | struct | prose | pp16384 |
|---|---:|---:|---:|---:|
| reserve 8192, int8, ple direct | 462 | 1108 | 358 | 27.4k Â± 10k |
| reserve 1024, int8, ple direct | 468 | 1115 | 359 | 27.0k Â± 10k |
| reserve 1024, int8, ple ram | 487 | 1113 | 380 | 33.9k |
| reserve 1024, nvfp4, ple ram | 514 | 1122 | 391 | 34.2k |

Through the server (8 slots, nvfp4, ple ram, 1000-token replies): 1 → ~300–368 tok/s, 2 → 589 aggregate,
4 → 923, 8 → 1,217. One slot: 330–386 for a single request. Another program sharing the GPU dropped one request to ~130.

- `ple-io ram` locks 20.3 GiB of RAM for this pack (`placed n-gram table 20.3GiB`).
- 512k context with nvfp4 and 8 slots: KV ceiling 16.7 GiB, about 2.48M tokens across slots.

## Electron / packaging

- Electron 45's npm package has no install script; the binary comes from `node node_modules/electron/install.js`
  (npm 11 does not run it automatically here).
- electron-builder needs an icon of at least 256×256; `resources/icon.png` is Basalt's SVG mark rendered at 512.
- The portable exe runs from `%TEMP%\<random>\basaltctl.exe`; `PORTABLE_EXECUTABLE_DIR` names the real folder.
  Checked: settings were read from next to the exe.
- Files read at run time (the tray icon) must be listed in `electron-builder.yml` `files`; `out/**` alone missed it.
- PowerShell does not wait for a GUI-subsystem exe started with `&`, so a background "completed" for
  `electron.exe .` does not mean the app exited. A second `electron.exe .` exits at once on the single-instance lock.

## End-to-end checks (2026-12-14, through the running app over the DevTools protocol)

`tests/e2e/cdp.mjs` drives the app: start it with `--remote-debugging-port=9333`, then `eval` calls `window.api`,
`nav` clicks a page, `shot` screenshots the window (or the embedded Basalt view with `basalt`), `errors` reloads
and prints exceptions. Screen captures of the desktop are not used: they would capture (or steal focus from)
whatever the user is doing.

- **Import:** an existing `basalt_config.json` became one profile with every value carried over.
- **Start → ready:** ~16 s for the Qwen4-35B-A3B Q8 pack; `/health` `loaded` flips once weights are in.
- **UTF-8:** Basalt's console printed `slots 8 Ã— up to` through a pipe until `PYTHONUTF8=1` and
  `PYTHONIOENCODING=utf-8` were set for the child; now `slots 8 × up to`.
- **Embedded page:** Basalt's console loads in the `WebContentsView` at the page area's bounds.
- **Test request:** streamed, first token 504-587 ms, 187-238 tok/s for a 28-token reply (another program used the GPU at the time).
- **Stop:** `taskkill /T /F` on `basalt.exe` ends the Python server and the engine; VRAM returns.
- **Closing the app** (window close) stops a running server before exiting; nothing is left running.
- **Refused config:** an unknown engine flag exits with code 2. Basalt prints the specific reason first
  (`error: model 'qwen4': --config <path>: --no-such-flag is not an engine flag`) and then a summary
  (`error: no model passed its checks`); the app shows the specific one.
- **Outside Basalt:** a Basalt started by hand is detected within 5 s as "running outside basaltctl". The port's
  listener (from `netstat -ano`) is the Python server, whose parent is `basalt.exe serve`; ending that tree stops it.
- **Checks:** all passed on the test PC; FFmpeg absent (info).
- **Update / rollback** (on a scratch copy of the release files, never the real install): installing v0.7.2 over
  v0.7.3 took 18 s (78 MB download) and `basalt.exe --version` reported v0.7.2; a user folder survived; rollback
  restored v0.7.3 with 268 files / 205.7 MB, identical to the real install. Requirements did not change between them.
- **Release zip layout:** one top folder `basalt-vX.Y.Z-windows-x64/` holding bin, serve, tools, data, docs,
  requirements.txt, README.md, LICENSE, THIRD_PARTY_LICENSES.
- **Fixes** (scratch copy): FFmpeg from BtbN (`ffmpeg-n9.0-latest-win64-gpl-shared-9.0.zip`, avformat-63) in 17 s;
  a new `.venv` with the 9 requirements in 12 s; the checks then passed.
- **Models:** the `hf download` metadata (`.cache\huggingface\download\<file>.metadata`) holds the commit, then the
  LFS etag, which is the file's SHA-256. Hashing the 41.6 GiB pack took 30 s and matched; the Hugging Face tree API
  (`/api/models/<repo>/tree/main?recursive=true`, `lfs.oid`) reported the same SHA-256, so no update.
- **GPU handoff** (settings key `makeRoom`): a listed program was detected within one 10 s poll; with Basalt
  stopped nothing was changed. The live run of pausing and loading again is under "GPU handoff, live" below.
- **Packaged build:** the unpacked build from `npm run dist` started, served and stopped Basalt the same way.

## Hugging Face downloads (2026-12-14)

- `GET https://huggingface.co/<repo>/resolve/<rev>/<file>` redirects to `us.aws.cdn.hf.co`, which answers Range
  requests with `206` and `Content-Range: bytes a-b/<size>` anywhere in a 34 GB file.
- `GET /api/models/<repo>?blobs=true` gives the commit (`sha`) and every file's `lfs.sha256` and size in one call
 . Downloads are pinned to that commit, so all ranges come from one file.
- A GGUF-only repository (e.g. `bartowski/Qwen_Qwen3-0.6B-GGUF`) is refused with an explanation.
- Real download into a scratch folder: 8 connections reached 31 MB/s (the line's ~250 Mbit/s); pause and resume
  twice kept 212 MB then 331 MB, each resume continuing at the recorded byte.
- Downloads list (v0.1.1): started a 32 GB pack, switched Models → Energy → Models: the row showed live progress
  (30 MB/s). Paused at 307 MiB; the paused row stayed after another page change; Resume continued from there;
  Discard deleted the partial file and the record. Killing the app mid-download and starting it again showed
  the download as paused (25 MiB) with Resume and Discard.
- Electron's `net.fetch` goes through Chromium's HTTP cache: a few seconds of test download left 401 MB in
  `%APPDATA%\<app>\Cache`. Downloads now pass `cache: 'no-store'`; a 106 MB test download then added 0 MB there.
- Earlier the same day the whole line delivered only ~3-6 MB/s: 3.7 MB/s on 1 connection, 3.1 MB/s on 8, and
  5.6 MB/s from Cloudflare's speed endpoint. So `hf download`'s slowness then was the line, not Hugging Face;
  parallel connections help only when one connection is the limit.

## Rename to basaltctl (2026-12-14)

The packaged build, started with `--hidden` (no window), carried over the real installation: `BasaltDeck.json` →
`basaltctl.json` next to the exe, and `<basalt>\basaltdeck` → `<basalt>\basaltctl` with the profile config and
its `.totals.json`. Electron's own folder is named after `productName` (`%APPDATA%\basaltctl`); the old
`%APPDATA%\BasaltDeck` held only Chromium caches and was deleted.

## Setting up a PC without CUDA or Python (2026-12-14)

- **What basalt.exe loads:** its import strings name `cublas64_13.dll`, `cublasLt64_13.dll`, `nvcuda.dll` (the
  driver), `nvcudart_hybrid64.dll` and the MSVC runtime (`msvcp140.dll`, `vcruntime140(_1).dll`,
  `msvcp140_atomic_wait.dll`) — not `cudart64_13.dll`: the CUDA runtime is linked in. `nvcudart_hybrid64.dll` is on
  no path on this PC and Basalt runs, so it is optional. The check therefore asks for cuBLAS only.
- **cuBLAS without the toolkit:** PyPI's `nvidia-cublas` 13.11.0.59 (365 MB) and `nvidia-cuda-runtime` 13.5.76
  (3 MB) have `win_amd64` wheels holding `nvidia/cu13/bin/x86_64/cublas64_13.dll`, `cublasLt64_13.dll` and
  `cudart64_13.dll`. With all CUDA folders removed from PATH, `basalt.exe --version` failed with `-1073741515`;
  with the wheel DLLs in `bin` it printed `v0.7.3`. A full `basalt serve` of the Qwen4-35B-A3B Q8 pack from a fresh
  install, CUDA off PATH, loaded and answered a chat request.
- **Portable Python:** astral-sh/python-build-standalone publishes
  `cpython-3.12.16+20261211-x86_64-pc-windows-msvc-install_only.tar.gz` (45 MB) with a `SHA256SUMS` asset; Windows'
  tar unpacks it, and a `.venv` made from it installed Basalt's 9 requirements (numpy 2.5.3 imports).
- **Fresh install end to end** (scratch folder, through the app's own functions): Basalt 0.7.3 from GitHub,
  portable Python, `.venv`, cuBLAS: 921 MB in all.
- **Basalt updates keep added DLLs:** a release swap replaces `bin`; cuBLAS and FFmpeg DLLs (by name) are copied
  from the outgoing `bin` into the new one, on update and on rollback.
- **Finding Basalt:** beside the app, `basalt`/`basalt-v*` folders in the home, Downloads, Desktop and
  `%LOCALAPPDATA%\Programs`, and in the root, `Apps`, `Tools`, `AI` and `Program Files` of drives C-J, plus a
  running `basalt.exe`. It found the install in 330 ms.
- **Model suggestions** are the rows of the installed Basalt's README "Models" table that link a Hugging Face repo
  (9 in 0.7.3; GLM, which needs converting, is left out).
- **Setup walk-through** (isolated test instance, fresh settings): found Basalt, checks all OK, picked the pack,
  created "Full speed" and "Shared GPU" with Full speed active; tour, ? menu and Guide rendered.

## basaltctl updating itself (2026-12-14)

- The portable exe's launcher stays running while the app runs and keeps the exe locked: neither overwriting
  ("cannot access the file because it is being used by another process") nor renaming worked. So the new exe is
  downloaded to `basaltctl.exe.new` and a helper swaps it after the launcher exits.
- A helper spawned by the app (even `detached`) never ran its swap: the launcher runs the app in a job object that
  ends every child when the launcher exits, which is exactly when the helper starts working. Run by hand, the same
  script swapped and relaunched correctly. Created through WMI (`Win32_Process.Create`), the helper is a child of
  the WMI service, outside the job, and it worked.
- GitHub release assets carry `digest: "sha256:…"`; the app checks downloads of itself and of Basalt against it.
- End to end against a local stand-in for the GitHub API (`BASALTCTL_UPDATE_API`) serving a real v0.1.1 build:
  v0.1.0 found it, downloaded and verified it, restarted, and v0.1.1 came up from the same path with the same
  arguments (its DevTools port answered); the old exe and the helper's files were gone.
- While `mrom1/basaltctl` is private, `GET /repos/mrom1/basaltctl/releases` answers 404 without a login; the app
  says releases may not be public yet.

## GPU handoff program list

- `Get-Process` with `MainWindowHandle` plus the GPU memory counters lists what a user would pick: programs with
  a window or VRAM, most VRAM first; Basalt, basaltctl and Windows' own shell processes are left out.
  The list shows window titles, which can be private (browser tabs): it is only shown in the app, never stored.

## Settings location

- Default `%APPDATA%\basaltctl\basaltctl.json`; a `basaltctl.json` (or old `BasaltDeck.json`) next to the exe wins
  (portable mode), so a copy that already has its file there keeps it.

## Testing beside a running basaltctl

- Dev runs (`electron.exe .`) and the installed exe used the same Electron userData folder, so they shared the
  single-instance lock: a second launch would quit and bring the other's window forward. Dev runs now use
  `%APPDATA%\basaltctl-dev`; `--user-data=<dir>` gives a test run its own lock.
- A window created hidden stops painting after a while; `Page.captureScreenshot` then never answers. Tests use
  `--offscreen` (a real window at x = -20000, `showInactive`, no taskbar button, not focusable): it painted every
  frame and was never the foreground window. The driver also emulates reduced motion and times calls out at 15 s.

## Windows facts

- `tar` first on PATH can be Git's GNU tar (`/usr/bin/tar: Cannot connect to C: resolve failed`); zips are
  extracted with `%SystemRoot%\System32\tar.exe` (bsdtar).
- `nvidia-smi --format=csv,noheader,nounits -lms 1000` streams one line per GPU per second from one process.
- nvidia-smi gives no per-process memory under WDDM. The `\GPU Process Memory(*)\Dedicated Usage` counters do
  (~1.2 s per read), but the NVIDIA Overlay reports an impossible 101 GB on a 32 GB card, so values above the card
  are dropped. Counter names are English; a localized Windows names them differently.
- `GET /metrics` `totals` (`requests`, `prompt`, `written`) persist across restarts in `<config>.totals.json`.

## Port already taken (2026-12-14)

Off-screen instance, a stand-in `basalt.exe` (a copy of whoami.exe) and test ports 18190/18191:

- A Node server listening on 127.0.0.1:18190: the start failed at once with "Port 18190 is in use by node.exe
  (pid …, started by powershell.exe). Stop that program, or use port 18191 instead." in the banner and the console
  (which used to stay empty), and as a previous run. "Use port 18191 and start" saved the port and started.
- A server answering `/health` like Basalt on 18191: the start failed naming it; a few seconds later the status
  became "Running outside basaltctl" and the reason stayed (it used to vanish at that moment).

## Diagnostics (2026-12-14, Axiom free plan, EU)

- Ingest: `POST https://eu-central-1.aws.edge.axiom.co/v1/ingest/<dataset>?timestamp-field=_time` with
  `Content-Type: application/x-ndjson` and `Content-Encoding: gzip` answers 200 `{"ingested":2,"failed":0,…}`.
  A Basic token for one dataset can ingest but gets 403 on both query endpoints.
- Query: `POST https://api.axiom.co/v1/datasets/_apl?format=tabular|legacy` works; the EU edge
  `…/v1/query/_apl` answered 400. An "advanced" token with every dataset action ticked can also ingest (its
  "create" action), but not manage tokens or monitors.
- Free plan (Axiom's limits page): 3 datasets, 256 fields per dataset, 30 days retention, 500 GB/month loading.
- In the app (off-screen instance, test dataset): a code whose address was changed to another host was refused
  ("not made by the app's developer, or it was changed"); the real code showed its name, host, dataset and end
  date, and turning it on sent `diag.on` with the system info at once. Page changes, a problem report (3.6 KB, no
  user name in paths) and its `report` event arrived and read back through the query API.
- Killing the app with diagnostics on and starting it again: diagnostics resumed, the killed session's queue was
  sent, and `app.unclean_exit` arrived before `diag.resumed`. Turning off deleted the queue and the stored code;
  an event logged just before was not in Axiom 20 s later. The code was only in the per-PC `diagnostics.json`,
  never in the portable settings file.

## Not run live

- **basalt-bench from the app:** not run, because another program used the GPU during the session; the table
  parser is unit-tested against the real output format, and `basalt-bench` itself was run by hand earlier.
- Start with Windows (`setLoginItemSettings`) and Windows notifications: wired up, not observed.

## Self-update renames a release-named exe (2026-12-15)

The swap script from `src/main/selfUpdate.ts`, run on two copies of a small test program that records its
arguments, in a folder with a space in its name:

- `basaltctl-0.1.0-portable.exe` plus `.new` and `.new.json` (version 0.2.1): afterwards only
  `basaltctl-0.2.1-portable.exe` existed, started with the profile to resume and
  `--updated-from=<old path>` (the space intact); `.old`, `.new`, `.new.json`, the argument file and the
  script itself were gone.
- With a file of the new name already there, that file stayed untouched and the update kept the old name.
- The tray menu was rebuilt on every server state change (each load percent); it now changes only with what it shows.

## GPU handoff, live (2026-12-15, Qwen4-35B-A3B Q8_0 pack, RTX 5090, Windows)

Measured first, through Basalt's own server:

| Setting changed | Basalt VRAM | Basalt RAM | Note |
|---|---|---|---|
| none (8 GB reserve, 8 slots, 512k, images, 8 GB conversation cache) | 21.2 GB | 24.5 GB | ~316 tok/s |
| reserve 16 GB | 13.5 GB | 24.3 GB | ~300 tok/s; context ceiling 754k |
| reserve 24 GB | 5.3 GB | 23.5 GB | ~124 tok/s; context ceiling 51k |
| 2 slots, 128k, images off, 2 GB cache | 20.8 GB | 16.1 GB | the light settings |

- VRAM follows the reserve alone: Basalt fills the rest with its elastic context cache. RAM follows the other
  settings together. The conversation cache fills only with use.
- `POST /unload` freed all VRAM and 24 GB of RAM in 3.9 s; `POST /load` took 22.6 s (a fresh start 26 s).
  `/sleep` is Linux only and `/v1/vram` needs `--vram-elastic` (Qwen3.8-Flash-Next only).
- With `min-free-vram-mib`, a request to an unloaded model while another program held the VRAM was refused
  (503 after 15 s) instead of loading; once the VRAM was free, the next request loaded it.
- Basalt refuses to start when too little VRAM is left for it ("no VRAM is left for the expert cache").

Through the app (off-screen instance, a copy of a profile on a test port, a renamed ping as the watched program):

- Enough room: the program was detected within 10 s and nothing changed.
- Pause: the model unloaded within 15 s (VRAM 23.9 → 2.1 GB used) and loaded again 33 s after the program closed.
- Automatic with a second Basalt holding the remaining VRAM (1.1 GB free) and RAM getting short: Basalt started
  again with 3 GB of VRAM kept free and the light settings; 3.1 GB were free afterwards. When the program closed,
  the profile's own settings came back with the same VRAM use as before.

## An exe updated by an older version renames itself (2026-12-15)

The packaged portable exe of 0.3.0, copied as `basaltctl-0.1.0-portable.exe` into a folder with a space in its path,
as an update by 0.1.0 or 0.2.0 leaves it (their helper swaps the file but keeps its name):

- Started, it renamed itself to `basaltctl-0.3.0-portable.exe` before opening a window and ran again under that name
  with its arguments and `--updated-from=<old path>`; the log has one `app.rename`, no unclean exit.
- With a file of the new name already there: that file stayed untouched, the exe kept its name and ran; a second
  start did not try again.
## CPU power and API prices (2026-12-17, Ryzen 9 9900X, RTX 5090, Windows 10 LTSC 2021)

- **No CPU power without a driver here:** the `Energy Meter` counter set exists but has no instances on this AMD CPU
  (it is an Intel/laptop thing); Basalt itself reports CPU load only, not watts. `systeminformation` has no CPU
  power on Windows either.
- **PawnIO 2.2.0** (`PawnIO_setup.exe -install -silent`) installs a signed kernel driver, service `PawnIO`, manual
  start, running. Its device opens only for administrators: unelevated, `CreateFile` fails with error 5. It takes
  plain IOCTLs (load a module 0x821, execute a function 0x841, device type 41394); no PawnIOLib.dll is needed.
- **`AMDFamily17.bin` (modules 0.2.12)** reads `0xC0010299` (units: 0xA1000, 1/2^16 J per count) and the package
  energy `0xC001029B`: 60-96 W package with Basalt serving. `RyzenSMU.bin` resolved the PM table (version 0x620205,
  SMU 0x624F00) but `ioctl_update_pm_table` failed with error 1359, so the RAPL package counter is what is used.
- **basaltctl-sensors** (LocalSystem service, auto start, `C:\Program Files\basaltctl-sensors`): installed and removed
  through the same PowerShell `Start-Process -Verb RunAs` script the app runs, from an elevated context; removal
  left PawnIO in place when the sensor had not installed it. An unelevated Node `net.connect` to
  `\\.\pipe\basaltctl-sensors` reads one JSON line a second; writing is refused (the pipe grants users read only).
- In the app (throwaway `--settings`), the hero showed GPU 369 W + CPU 109 W while another program used Basalt; the
  meter booked CPU energy per hour and per minute.
- **Not run live:** the install and removal from the app's own buttons (each needs the user at the Windows prompt),
  and "No" at that prompt (exit 1223, unit-tested).
- **OpenRouter** `GET https://openrouter.ai/api/v1/models`: no key, 472 models, prices per token as decimal strings
  (`prompt`, `completion`, `input_cache_read`, `input_cache_write`, `input_cache_write_1h`), long-prompt prices in
  `overrides` (`min_prompt_tokens`), `-1` for variable pricing, `:batch`/`:tee`/`:free` variants, `is_open_weight`.
  `qwen/qwen4-35b-a3b` is listed (no cache prices).
- **Frankfurter** `GET https://api.frankfurter.dev/v1/latest?base=USD&symbols=EUR`: `{"amount":1.0,"base":"USD",
  "date":"2026-12-16","rates":{"EUR":0.93423}}` (ECB reference rates, no key).
- **Basalt's totals** (`serve/totals.py`): `reused` counts the prompt tokens served from cache, kept in
  `<config>.totals.json` like `prompt`; Basalt's own price figure bills new prompt tokens at the cache-write price
  and reused ones at the cache-hit price.
