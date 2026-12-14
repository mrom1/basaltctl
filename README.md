# BasaltDeck

A portable Windows manager for the [Basalt](https://github.com/jesdga95/basalt) local inference engine. One exe,
one settings file next to it.

Status: **M0** — the shell, the settings file and the Basalt folder check. What comes next: [PLAN.md](PLAN.md).

## Develop

```powershell
npm install
node node_modules/electron/install.js   # Electron's binary; npm 11 does not fetch it on install
npm run dev        # hot-reloading dev run; settings go to .dev-data\BasaltDeck.json
npm test
npm run typecheck
npm run dist       # dist\BasaltDeck-<version>-portable.exe
```

## Credits

Basalt's mark, colours and the Geist fonts come from Basalt (MIT). Geist is under the SIL Open Font License
(`src/renderer/src/assets/fonts/OFL.txt`).
