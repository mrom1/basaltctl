# Verified findings

Facts about Basalt and this machine that the app relies on, with how they were checked. Basalt v0.7.3 (Windows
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
- **Readiness:** `GET /health` returns JSON with `loaded: true` once weights are in. Load of the Unbound Q8 pack:
  ~19 s.
- **Pages:** `/` (console with Requests/Slots/Hardware/Logs tabs, `#tab=req|slots|hw|logs`), `/api-monitor`
  (request inspector). Chat is a panel opened from the top bar. Pricing ("what these tokens would cost at API
  prices") is in the `…` menu.
- **JSON endpoints:** `/v1/status`, `/metrics` (JSON; Prometheus with `?format=prometheus`), `/slots`,
  `/v1/models`, `/api/state/stream` (SSE), `/api/logs/stream` (SSE).
- **Energy:** Basalt exposes GPU power only live (`/metrics` `history.gpus[].power`, 60 s) and as
  `basalt_gpu_power_watts`; nothing accumulates. BasaltDeck must sample and store it itself.
- **`vram-elastic` is Flash-Next only**; for Qwen4 the VRAM reserve is fixed at start.
- **`idle-sleep` is Linux only**; `idle-unload` works on Windows.

## Performance (Unbound Q8_0 pack, `Qwen4-35B-A3B-Unbound-NVFP4-PLE-Q8_0.basalt`)

`basalt-bench -r 2`, tok/s, GPU otherwise idle:

| Settings | conv | struct | prose | pp16384 |
|---|---:|---:|---:|---:|
| reserve 8192, int8, ple direct | 462 | 1108 | 358 | 27.4k ± 10k |
| reserve 1024, int8, ple direct | 468 | 1115 | 359 | 27.0k ± 10k |
| reserve 1024, int8, ple ram | 487 | 1113 | 380 | 33.9k |
| reserve 1024, nvfp4, ple ram | 514 | 1122 | 391 | 34.2k |

Through the server (8 slots, nvfp4, ple ram, 1000-token replies): 1 → ~300–368 tok/s, 2 → 589 aggregate,
4 → 923, 8 → 1,217. One slot: 330–386 for a single request. A game sharing the GPU dropped one request to ~130.

- `ple-io ram` locks 20.3 GiB of RAM for this pack (`placed n-gram table 20.3GiB`).
- 512k context with nvfp4 and 8 slots: KV ceiling 16.7 GiB, about 2.48M tokens across slots.

## Electron / packaging

- Electron 45's npm package has no install script; the binary comes from `node node_modules/electron/install.js`
  (npm 11 does not run it automatically here).
- electron-builder needs an icon of at least 256×256; `resources/icon.png` is Basalt's SVG mark rendered at 512.
- The portable exe runs from `%TEMP%\<random>\BasaltDeck.exe`; `PORTABLE_EXECUTABLE_DIR` names the real folder.
  Checked: settings were read from next to the exe.
