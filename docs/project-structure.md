# Project structure

```text
LanDrop/
├── src/                    Shared desktop and phone TypeScript interface
│   ├── app.ts              Startup and cross-feature coordination
│   ├── api.ts              HTTP boundary and response validation
│   ├── session.ts          Authentication and reconnect state
│   ├── features/           Files, pairing, devices and uploads
│   └── ui/                 Controls, dialogs, navigation and preferences
├── desktop/                Electron main process, preload, tray and private service client
├── landrop/                Python HTTP, catalog, sessions, settings and transfer engine
├── service.py              Private Python worker entry point
├── maintenance.py          Standalone installer/uninstaller controller entry point
├── main.py                 Source Electron launcher and standalone headless service
├── tests/
│   ├── desktop/            Electron boundary and profile-migration tests
│   ├── frontend/           Browser behavior tests
│   ├── integration/        Private worker and transfer scenarios
│   └── test_*.py           Engine, data compatibility and CLI regressions
├── scripts/                Build, package, verification and delivery tools
├── installer/inno/         Native transactional installer
├── resources/              Brand masters, exported icons and licenses
├── docs/                   Development and usage documentation
├── installers/             Current user-facing installer
└── .packaging/             Candidate payloads, fingerprints and recovery records
```

`pnpm build` generates `landrop/web/` from `src/`. The private Python service serves those exact files to the Electron window and phone browser. `desktop/main.cjs` owns windows, tray, native dialogs and the complete application lifecycle. `landrop/worker.py` exposes a fixed authenticated stdio protocol to that host.

The HTTP service owns saved settings, shared files and transfer state. A desktop administrator request requires both the HttpOnly session cookie and the instance proof injected by its owning Electron window. Phone requests use their temporary pairing session. Native file selection returns only the paths chosen through the operating-system dialog.

Theme roles and geometry come from `landrop/ui_theme.json` and `landrop/window_shell.json`. The build generates browser variables from those files, and Electron reads the same contracts for its caption and tray.

`landrop/version.json` supplies the product version. The webpage build synchronizes `package.json` before capturing its inputs. Packaging verifies that version, freezes `LanDrop.Service.exe` with its Python runtime and the one-file `LanDrop.Maintenance.exe`, then builds `LanDrop.exe` with Electron. The service is installed at `resources/service/LanDrop.Service.exe`, and the maintenance controller at `resources/maintenance/LanDrop.Maintenance.exe`.

The installer extracts the standalone maintenance executable. It verifies process identity, the profile instance lock and fresh PID/version/nonce lifecycle responses before allowing normal shutdown. Busy transfers and unapplied drafts block its exit request. The Electron host executable continues to use its complete runtime directory.

Application data remains under `%LOCALAPPDATA%/LanDrop`. Its existing settings schema and received/shared-file directories continue across the host migration. Electron stores browser data in `electron-profile/`. On first use, valid existing WebView2 local storage is copied into the new session while the original profile is retained.
