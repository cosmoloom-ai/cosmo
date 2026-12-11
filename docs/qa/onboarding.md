# QA: Onboarding

Code: `ui/surfaces/onboarding.js, overlays/onboarding.rs`. Wave 10 (group 10a).

## Checked

- Light theme at 1000x680 (`L1000-*`), dark theme at 2560x1440 (`DL-*`), light at 2560x1440 (`LL-*`), the named dark theme *harbor* with an accent and a `danger` override in Turkish at 1000x680 (`NT-*`).
- Escape closes it and the app's shortcuts work afterwards (Ctrl+N, Ctrl+K); a click on its controls never takes the keyboard (kit buttons are divs).
- Long texts: cut with an ellipsis where they are single-line, the whole text on hover.
- Hover and active states from the kit; disabled controls dimmed; enter animations from the kit (none with reduced motion: the runtime skips transitions).
- en and tr strings (the i18n parity test passes).
- All six steps in English and Turkish, language switch, Skip question, Back/Next/Finish.

## Defects found and fixed

- Ctrl+N and other shortcuts opened dialogs under it. Cause: see app root.
- Escape did nothing. Cause: it now asks to skip (finishes on the last step).
- Back/Next moved down on the Skills step. Cause: the card grew with a two-line subtitle; it has one height now.
- After the agent step the keyboard was lost (Escape did nothing). Cause: see app root (`focus_lost`).
- Wave 11b, the one-off seen in wave 10a: an empty Settings scrim with no dialog after Ctrl+, and "Show again". Reproduced headless only after a dev reload (`COSMO_UI_DEV=1`, a script saved meanwhile): Settings' script view then came from the pool and loaded again, its old listener took the `renew` and the new view drew nothing, so only the window's scrim showed. Same root cause as the blank sidebar and page after a save; fixed in `jsui` (`bridge::fresh_events`, see `docs/ui-scripts.md` › Working on scripts). Without a reload it did not reproduce (headless, and in the app: Ctrl+, then Show again at once, three times).

## Tests

- e2e_tests::pickers::onboarding_walks_its_steps_with_the_agent_picker (existing)
- e2e_tests::layers::onboarding_keeps_the_keyboard_and_its_confirmation_answers_escape (new)
- e2e_tests::layers::show_again_right_after_opening_settings_shows_the_onboarding (wave 11b: Ctrl+, then Show again, three rounds, a dev reload before the last; fails without the fix)

## Screenshots

In `C:\Users\coredumpdev\AppData\Local\Temp\claude\s\675372071113\scratchpad\js\w10\10a`:

- `L1000-onb-1.png`
- `L1000-onb-2.png`
- `L1000-onb-3.png`
- `L1000-onb-4.png`
- `NT-onb-1.png`
- `NT-onb-2.png`
- `NT-onb-3.png`
- `NT-onb-4.png`
- `NT-onb-5.png`
- `NT-onb-6.png`
- `15-pal-ports.png`
