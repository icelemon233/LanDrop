# Local packaging and upgrades

Use `pwsh -File scripts/deliver.ps1` for a complete local delivery. The default verifies a new package, prepares the actual installed version as the recovery baseline, waits for existing work, upgrades an existing daily installation, validates it, and restores its previous window/tray/closed state. Use `-PackageOnly` for an explicitly package-only task. A missing installation never implies permission for a first install.

The user-facing artifact is `installers/LanDrop-<version>-windows-x64-setup.exe`. Portable and source exports are opt-in. Internal artifacts live under `.packaging/`: staged candidates, exact source snapshots and locks, build/validation records, current receipts and a separate rollback bundle. `state.json` is the locator; consumers must not assume a `.build.json` or `.sha256` beside the public installer.

The runtime payload is verified against the final installer manifest. Frontend/native input fingerprints reject stale outputs. Source snapshots include uncommitted build inputs and identify them honestly; a baseline Git commit is not represented as the complete source of a dirty build.

Only the current and previous usable releases are retained after the applicable successful validation. The local baseline is the version actually installed before upgrading, even when an intermediate version was only packaged. Without a local installation, use the previous verified delivery. Retired payload directories are removed only after their manifest hashes match and no active candidate, retained version or running process needs them. Cleanup uses recorded paths and hashes; unknown/changed files, other target variants, source history and user data are preserved. Do not recursively clear legacy `dist`, `build`, or `release` directories.

The lifecycle channel is a fixed `maintenance-request.json` / `maintenance.json` pair in the application's existing user-data directory. Requests must match the product, running PID, fresh nonce and timestamp. Reports contain only lifecycle metadata. Inspecting does not stop work. Existing tasks and drafts block exit; each exit nonce is attempted once. An older running version without this channel is preserved and requires a normal user exit before the first migration.

Post-install rollback is permitted only with a matching, complete recovery bundle and a successful old → new → old synthetic data check for the unchanged data contract. Installer transaction rollback is separate. Unsupported migrations or failed checks stop automatic upgrade/recovery rather than overwriting user data. Reconstructed internal recovery installers are labelled as reconstructed and preserve the exact old program payload; they are not republished as original release bytes.

The public release workflow uploads the validated installer only. Build/source records are separate workflow artifacts. Verified release markers support target-scoped two-version retention; history without a verified fallback marker is preserved with a diagnostic. No local build creates a tag, commit or public release.

## Verification

- `node --test scripts/cinna-delivery.test.mjs scripts/cinna-release-policy.test.mjs`
- Existing application type/lint/unit checks and production builds.
- `installer/inno/test.ps1` and `test-custom.ps1` for changed installer/maintenance behavior, with isolated registration, directories and shortcuts.
- `scripts/verify-delivery.ps1` checks real packaged/installed files and an isolated application startup.
- `scripts/verify-rollback.ps1` tests actual old and new data readers/writers using synthetic profiles/state only.

The default code and installer metadata remain in the project. No runtime depends on a Codex skill path or another repository. Shared delivery scripts must stay byte-identical across the three Windows projects; product paths and data-contract inputs are configured in `scripts/cinna-product.json`.
