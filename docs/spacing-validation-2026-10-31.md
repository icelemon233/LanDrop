# Spacing validation — 2026-10-31

`landrop/window_shell.json` contains the approved 20 desktop spacing roles. `scripts/build.mjs` exports them into the generated theme stylesheet. Shared Windows styles now cover panel padding, headings, buttons, file records, images/captions, field feedback and dialogs. Phone spacing overrides retain the existing phone layout and touch targets.

The settings divider occupies the 16px section gap. Wrapped field/action rows keep their own 12px gap. Dialog feedback appears before the footer, with no reserved empty error row. The custom select measures its menu at the final width, includes panel borders, leaves 4px above or below the trigger, and scrolls within the available space. The connection panel stacks at narrow desktop widths to keep device actions inside the content area.

## Verification

- `pnpm check`, `pnpm build` and all 15 frontend tests passed.
- `.venv/Scripts/python.exe -m unittest discover -s tests -v`: all 86 Python tests passed.
- Started from current sources using `--state-dir .local/ui-spacing-20261031 --test-data --qa-loopback --port 0`. Test data and the listener were isolated from the daily profile.
- Inspected the Windows window and WebView at 192 DPI, zoom 1 / DPR 2, in both themes.
- Measured panel inset 24px; heading → content 16px; section gap 16px; button groups 12px; button icon gap 4px; button/field insets 12px; image → text 16px; image → caption 8px; file record vertical insets 12px; primary → secondary text 4px.
- Folder dialog: field → wrapped error 8px; error → footer actions 24px. No visible error also leaves exactly 24px before the actions.
- A temporary long-option fixture opened upward with 4px clearance and internal scrolling; its panel stayed 8px inside the viewport. End/Escape returned focus to the trigger without changing its selected value. The fixture was removed after verification.
- Retested the 620×760 CSS viewport after fixing the connection panel: content width and scroll width both 384px. The 920×680 viewport also passed. These checks do not represent additional native DPI settings.
- A separate 390px phone browser session against the isolated loopback service retained 48px buttons and the existing 8px button icon gap, with no page overflow.

The file-list sample was synthetic and stayed in the isolated QA directory. Geometry records are retained in `.local/ui-spacing-20261031/spacing-checks.json`. The application exited normally and removed its runtime registration. No daily files or transfers were changed.
