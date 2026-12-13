# Development

Use Node.js 24, pnpm 11.25.0 and Python 3.12 on Windows x64. The declared deployment minimum is Windows 10 version 1903, build 18362, with Windows 11 also targeted. Current validation uses Windows 11. Windows 10 version 1903 awaits physical-system testing. Electron 45 owns the desktop window. The packaged Python transfer service carries its runtime. `landrop/version.json` supplies the product version. The webpage build synchronizes `package.json` before recording its input fingerprint, and packaging checks the two values.

```powershell
python -m venv .venv
.venv/Scripts/python.exe -m pip install -r requirements-build.txt
pnpm install --frozen-lockfile
pnpm check
pnpm test
.venv/Scripts/python.exe -m unittest discover -s tests -v
pnpm dev
```

`pnpm dev` compiles the shared webpage and launches the real Electron host with its private Python worker. `pnpm dev:renderer` watches TypeScript for browser-code debugging. `pnpm desktop` launches Electron against the existing compiled webpage. The application continues to use the Python service's authenticated loopback origin in development.

## Commands

| Command | Result |
| --- | --- |
| `pnpm check` | Strict TypeScript, desktop syntax and existing browser/desktop regressions |
| `pnpm test` | Browser, desktop-boundary and isolated live-worker transfer tests |
| `pnpm build` | Shared desktop/phone webpage under `landrop/web/` |
| `pnpm build:app` | Complete Electron and Python-service payload |
| `pnpm package` | Package-only Inno installer |
| `pwsh -File scripts/deliver.ps1 -PackageOnly` | Complete verified package-only delivery |

The browser tests consume compiled modules, so `check` and `test` prepare the webpage before running them. The source tree and ownership boundaries are described in [project structure](project-structure.md).

## Isolation and authentication

```powershell
pnpm dev --test-data --qa-loopback --state-dir .local/electron-qa --port 0
```

Synthetic QA uses a separate state directory and displays the existing test banner. The service binds only to loopback with `--qa-loopback`. The Electron host gives its worker a fresh secret through the private parent pipe. The worker establishes the administrator cookie through that channel, and its HTTP administrator routes require the owning host's request proof. The phone pairing flow retains its separate expiring credential and HttpOnly cookie.

The preload exposes fixed context and lifecycle-status calls. The main process verifies the sender window, main frame and current instance URL. Native file dialogs, received-folder opening, activation, theme and exit are allowlisted worker requests. The service keeps the existing validation, upload ownership, atomic file commits, cancellation and path checks.

Closing the window follows the saved tray/exit preference. A visible tray restore entry is available before the window can hide. Final exit closes owned downloads and transfers through normal service shutdown. Fresh product/PID/nonce maintenance requests wait for active jobs and unapplied drafts. Closing the private parent pipe also lets an orphaned service shut down normally.

## Packaging

`scripts/package.py` freezes only the transfer worker, then invokes the pinned Electron builder. `resources/service/` contains the worker and its Python libraries. Electron/Chromium and Python/component licenses are included in the payload. Icon exports still come from `project.json` through `scripts/export_brand.py`.

The Inno Setup 7.1.0 installer retains the existing application identity, scope, install path and user-data directory. `RequiresWebView2` is false for the Electron payload. Its `BackgroundExecutables` list includes the transfer worker. `MaintenanceHelper` identifies the independently executable `resources/maintenance/LanDrop.Maintenance.exe`, which carries its own Python runtime. The shared native installer offers current-user/all-users scope and desktop/Start-menu shortcuts.

The standalone controller accepts `--headless --check-running` and `--headless --prepare-upgrade`. It returns 0 for verified quiescence, 10 for a running or non-idle profile, and 20 when identity or state cannot be verified. `--prepare-upgrade` uses the existing private lifecycle-file protocol and waits for owned process handles and the exclusive profile lock. It preserves active transfers and unapplied drafts. QA supplies `--test-data --qa-loopback --state-dir <absolute isolated profile>`. A copied controller can run by itself from the installer's temporary directory.

`scripts/verify-delivery.py` compares the real ASAR and frozen webpage resources, runs the packaged Electron self-test on synthetic data and checks normal exit. GUI verification has separate real-window evidence. `scripts/verify-data-roundtrip.py` exercises actual old/new/old readers and writers, using the packaged transfer worker for Electron versions.

`main.py --headless` remains a standalone transfer-service CLI with normal instance and updater controls. It uses the same settings, sessions and transfer engine. The desktop entry launches Electron, and packaged services use `service.py`. Historical GUI observations retain their original version and archived host context.

See [packaging and upgrades](packaging.md) for exact source snapshots, payload hashes, recovery bundles and isolated installer checks.
