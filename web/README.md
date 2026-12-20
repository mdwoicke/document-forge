# Delivery Forge web

React 18 + Vite + TypeScript, zustand, hash router, plain CSS with custom properties. No UI kit.

```
npm install            # inside web/ only
npm run dev            # :4870, proxies /api to the server on :4850
npm run dev:mock       # :4870 with fixture data, no server (VITE_MOCK=1)
npm run build          # tsc --noEmit, then vite build into web/dist
npm run contrast       # WCAG AA check over every token pair, both themes
npm run shots          # Playwright tour of a running dev:mock server into web/shots/
```

`shots` fails on any console error or horizontal overflow. It uses `@playwright/test` from the repo root and falls back to the newest headless Chromium under %LOCALAPPDATA%\ms-playwright (Windows only) if Playwright's own build is missing.

## Tokens and what colour means

Defined in `src/styles/tokens.css` for light and dark. Use the variables only; never write a hex value in a component.

| Token | Meaning: use it for this and nothing else |
| --- | --- |
| `--teal` | The active moment: the current stage, the focused trace thread, the primary action, focus rings |
| `--amber` | A human needs to answer this: assumptions, open questions, approvals waiting |
| `--red` | Failures and conflicts |
| `--green` | Passed or approved |
| `--ink`, `--muted` | Body and secondary text |
| `--paper`, `--surface`, `--surface-2`, `--line`, `--line-strong` | Page, cards, wells and headers, dividers, control borders |
| `--{teal,amber,red,green}-tint`, `-line` | Backgrounds and borders for a coloured tag, chip or callout |
| `--on-{teal,amber,red,green}` | Text on a solid coloured fill |

Surfaces are solid; no gradients, no glow. Motion uses `--t-fast/med/slow` (120 to 220 ms), only where it explains a change, and is switched off under `prefers-reduced-motion`.

## Adding a screen

1. Write `src/screens/<area>/<Name>Screen.tsx` with a default export.
2. Add one line to `projectScreens` in `src/screens/registry.ts`:
   `design: lazyScreen(() => import('./design/DesignScreen.tsx')),`

Until a stage has an entry, the shell shows the `<Empty>` "being built" state. A locked stage shows `<Locked>` unless the entry sets `allowWhenLocked`. Settings sections work the same way through `settingsSections`.

Inside a stage screen:

- `PageHead` for the eyebrow, title, lede and actions.
- `RunStage` (`components/RunPanel.tsx`) for Run/Re-run, the live progress card from the SSE run events, and the model-unavailable choices (replay, built-in rules, settings).
- `GateFooter` (`shell/Gate.tsx`) renders the approval bar in the shell's gate slot. Pass `what`, `summary`, `approveLabel`, and `blockedReason` when the screen knows why approval must wait. It handles roles, the `A` shortcut, the palette action and Send back.
- Wrap every item that has an id in `<TraceTarget id=…>` (or pass `rowTrace` to `Table`). Clicking it, or pressing Enter or `T`, calls `GET /projects/:p/trace/:id`, opens the lineage strip, highlights the cited sentences in the source panel and dims everything unrelated to 45 percent. Esc clears. An item with no source shows the amber "Assumption: not stated in the source" chip. Read state with `useTrace()`.
- Register screen commands with `useScreenAction({ id, label, hint, run, disabledReason })`. They appear in the palette, and the ids `edit` (`e`) and `add-req` are bound to keys. Use the source panel's picked sentence through `useUi((s) => s.pickedSentence)` and `registerAction({ id: 'source.sentence', ... })`.
- Check roles with `can.edit/decide/admin(role)` from `store/session.ts`, and pass `whyNot.*(role)` as `disabledReason` so a disabled button explains itself.
- Show `Loading` (skeletons), `Empty`, `ErrorState`, `ModelUnavailable` or `Locked` from `components/states.tsx`. Never leave a blank area.
- Every server call goes through `api` in `src/api/client.ts`; errors arrive as `ApiError` with a plain message. Use `messageOf(e)` in a `toast(…, 'red')`.

## Components

`components/primitives.tsx`: Button (variants default, primary, approve, danger, ghost; `disabledReason`, `kbd`), Pill, Tag, Kbd, Tooltip, Meter, Field, Segmented, Tabs and TabPanel, Callout, Stat, Section, PageHead.
`components/Table.tsx`: sortable, sticky header, grouped rows, arrow keys, `e` to edit, rows as trace targets.
`components/Dialog.tsx`: Dialog and Drawer, with focus trap and Esc.
`components/Diff.tsx`: word diff, `inline`, `side` or `auto`.
`components/Mermaid.tsx`: lazy-loaded, themed from the tokens, re-renders on theme change, shows an error state with the source. No screen uses it yet, so it has not been rendered; the first screen that does should check it in both themes.
`components/states.tsx`, `components/Toasts.tsx` (`toast()` from `store/ui.ts`), `components/Icon.tsx`.

## Keyboard

Ctrl+K palette, `?` help, Alt+1 to 9 and Alt+0 for stages 1 to 10, Alt+- for stage 11, `[` folds the rail, `]` folds the source panel, `j`/`k` next and previous item, Enter selects, `e` edits, `a` approves, Esc closes or clears. Single-key shortcuts are ignored while typing in a field.

## Mock mode

`VITE_MOCK=1` (or `npm run dev:mock`) serves fixtures from `src/api/fixtures.ts` through `src/api/mock.ts`; the mock is a dynamic import and is not in the production bundle. Two fictional projects: Harborview Eligibility File Intake (stage 3 waiting) and Saltmarsh Claims Status Feed (complete, for full lineage). Sign in as `admin`, `author`, `reviewer` or `viewer` with any password except `wrong`.

Flags in localStorage: `forge.mock.down=1` makes model runs fail as provider-unavailable; `forge.mock.empty=1` starts with no projects.
