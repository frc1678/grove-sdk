---
name: grove-sdk-lessons
description: Lessons for developing and releasing @frc1678/grove-sdk itself. Load it before changing anything under src/build (vite.config.ts helpers such as groveVersionDefine, groveIndex, groveTutorials) or any other plain-.js export (search-index, tutorial-catalog, lint); before adding TypeScript syntax the apps' erasableSyntaxOnly setting rejects (parameter properties, enums, namespaces); before merging a pull request apps already pin by commit (merge commit vs squash); when an SDK change "isn't showing up" in an app (pinned #sha, bumping the pin, bun install, DependencyLoop); when changing the sandbox's refused-write behaviour (TutorialModeError), the cell grid (useCellGrid: pointerdown, dialogs, copy), the Tailwind @source line in the README, or GroveIcon. Also: this repository is public.
---

# Developing and releasing the Grove SDK

`README.md` documents the API for app authors, and its "Developing the SDK"
section has the commands (`bun run typecheck && bun run test`, `bun link`).
This skill adds the rules that are easy to break from inside this repo,
because this repo's own checks don't catch them.

**This repository is public.** Never commit a secret, a key, a deployment
credential, or any student or roster data, including in tests, fixtures,
examples or commit messages. Use obviously fake values.

## Exports that Node loads must stay plain JavaScript

- `@frc1678/grove-sdk/build` (`src/build/*.js`, with sibling `.d.ts` files)
  is imported by each app's `vite.config.ts`, which Node loads directly.
  Node refuses to strip types from files under `node_modules`
  (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`). A `.ts` build export passes
  this repo's typecheck and tests and still breaks every app's build.
- The same holds for the other `.js` exports in `package.json`
  (`./search-index`, `./tutorial-catalog`, `./lint`). Keep them `.js` with a
  hand-written `.d.ts` beside each, and keep the two in step.
- **Only building an app catches a mistake here.** Before merging a change to
  these files, build at least one app against it (`bun link` here and
  `bun link @frc1678/grove-sdk` in the app, or pin the branch commit in an
  app), then run the app's `bun run build`.

## Compile under the apps' settings

The apps compile the SDK's TypeScript source themselves (the package ships
`src`, there is no build step), so the SDK uses the apps' strictest settings,
including `erasableSyntaxOnly` (`tsconfig.json`). Don't use syntax it
rejects: parameter properties (`constructor(private x)`), `enum`,
`namespace`. A parameter property once broke an app's build.

## How apps pick up a release

- **Apps pin a commit:** `"@frc1678/grove-sdk": "github:frc1678/grove-sdk#<sha>"`.
  Merging here ships nothing to any app. An app moves only when its pin is
  bumped: edit the sha in its `package.json`, then run `bun install` so the
  lockfile follows. `bun add github:frc1678/grove-sdk#<sha>` fails with
  `DependencyLoop`; edit the file instead.
- **Order of a change that spans repos:** merge the SDK first, then bump each
  app's pin and ship the apps. An app whose pin names an unmerged branch
  commit works only while that commit stays reachable.
- **Use a merge commit, not a squash, for a pull request apps already pin.**
  When apps were pinned to a commit on the branch during development, a
  squash merge drops that commit from `main`'s history, and the pins can stop
  resolving. Tutorial mode (#42) was merged with a merge commit for that
  reason.
- `.github/workflows/ci.yml` (lint, typecheck, test) is the gate. Its header
  comment predates commit pins; a break here reaches an app when that app
  bumps its pin, not on its next install.

## API and compatibility rules

- **Apps upgrade one at a time, by pin.** A change that removes or changes
  the meaning of an export, prop or argument breaks each app only when that
  app bumps, possibly weeks later. Prefer adding beside the old API, and say
  in the pull request what an app must change when it bumps.
- **Tutorial sandbox: a refused write rejects** with `TutorialModeError`
  (`src/sandbox/client.ts`); it never resolves `null`. An app's background
  outbox once treated a `null` as "sent" and nearly marked real records as
  sent. Keep the rejection, and keep the README's "Writes outside Convex"
  advice that apps check `useTutorialMode()` for their own fetches, storage
  and cross-app clients.
- **Tutorial sandbox: a tutorial ends with a new page** (`src/tutorials/leave.ts`),
  never by closing the sandbox under the old one. Whatever was begun in
  practice (a toast's Undo, `useCellGrid`'s undo and redo, a save on a timer,
  an open dialog) calls the client after the end, when a closed sandbox sends
  it for real. Tried and
  left: dismissing toasts (misses timers), remounting (misses toasts and
  timers), tying each hook to its run (misses dialogs, and refuses real saves
  from a callback the app kept). So nothing real may wait in memory for a
  tutorial to end: say "not saved" when the tutorial starts instead. The new
  page also takes the app's messages with it, so a real save refused during the
  tutorial (`sandbox.refused`) is said on the card, and the person ends it.
- **Tailwind:** apps must add `@source "../node_modules/@frc1678/grove-sdk/src";`
  to their CSS, or SDK components render unstyled. Keep that line in the
  README, and mention it again wherever a new styled component is documented.
- **`GroveIcon` is a copy of the hub's mark** (`src/react/GroveIcon.tsx`,
  used by the "Back to the Grove" menu item). A change to the hub's logo is
  not finished until this copy changes and the apps bump their pins.

## Cell grid (`useCellGrid`, `src/react/cellGrid/`)

- The grid must register on `pointerdown`, not `click` or `mousedown`, or a
  phone tap never completes a selection.
- The click comes after `pointerdown`, and the browser gives it to whatever is
  under the finger by then. Anything the grid draws on the press (a dot, the
  bar, the fill handle) must let presses through until that click is over
  (`letTapThrough`), or links and buttons near a cell's corners, and rows low
  on a phone's screen, do nothing. A test that calls `fireEvent.click` on the
  link cannot see this: tap in a real browser.
- Inside a dialog, the layer, phone bar and toast mount inside the dialog
  (`ui.ts`), positioned against the layer's own rect. A transformed modal
  makes `position: fixed` relative to itself, and anything mounted on
  `<body>` counts as a tap outside the dialog and closes it.
- The bar's Copy goes through `document.execCommand("copy")` and the grid's
  own copy handler, so the copied text is the grid's, not the browser
  selection's.

## Getting back online (`src/react/reconnect.ts`)

- Convex tries again at once only on the browser's `online` event, and only
  while it is waiting between tries. Its listener is undocumented;
  `reconnect.test.tsx` fails if an upgrade drops it.
- `online` is a page-wide event. Before firing it from anywhere else, check
  what the apps do with it: a listener should look at `navigator.onLine`.
- A socket that hangs while connecting is worse than one refused. Convex
  gives up on it after a minute without closing it, and Chrome queues later
  sockets to that address behind it. Close it.
- Nothing tells a hung socket from a slow one, and any repeated limit on
  connecting cuts off a link slower than the limit for good. So tries are cut
  short only when someone comes back to the page, and twice per outage.
  Closing them after 20 and 40 s unprompted made slow links 2 to 4 times
  slower to connect.
- In a test, a client whose socket never opened does not finish `close()`
  until that socket closes.

## Files loaded later (`src/react/loadChunk.ts`, `groveLazy.tsx`)

- Static hosting answers a missing file with `index.html` and a 200, so a
  file a deploy removed looks like a broken script, not a 404. Compare the
  served page's entry script with the running one to tell a deploy from a
  bad connection.
- The module standard lets a browser refuse a specifier for the page's whole
  life once its import failed, so a retry is a bonus and the reload is the
  fix. Do not retry with a changed address (`?t=1`): that loads a second copy
  of the module, and every file it imports still has its old address.
- Guard the reload per file, not per tab. A page that loads two files would
  otherwise clear the guard with the one that works and reload forever for
  the one that does not.
- "Has something been typed" is tracked from `input` events, not from field
  values: a form that opens filled in would block every reload.

## Answers kept on the device (`src/react/useCachedQuery.ts`, `src/sandbox/unsaved.ts`)

- `useQuery` hands back optimistic updates as if they were answers. Anything
  that stores or remembers a live answer must ask `app.unsaved.has(name)`
  first, or a change that never reached the server comes back looking saved.
- `connectionState().hasInflightRequests` is the wrong test for that: it is
  true for every action and unrelated mutation too, so a busy page would
  never store anything.
- A change the server accepted often gives the very same answer again.
  Waiting for a new answer to store it means it is never stored; look again
  when the mutation settles.

## "Leave site?" (`src/react/unloadPrompt.ts`)

- @convex-dev/auth asks it during every token refresh, with no option to stop
  it. Its listener cannot be told from an app's, so all of them are stopped
  and an app speaks through `useUnsavedWarning`. Do not swap
  `window.addEventListener` to pick the library's out: that would sit inside
  sign-in.
- Chrome runs window's listeners in the order they were added, capture or
  not, so ours is added as the module loads.
- Any new code here that leaves the page by itself goes through
  `leaveQuietly`. Its mark is good for one leave: the next `beforeunload`
  uses it up, and a leave that never begins loses it after two seconds. A mark
  that stayed would hide a real warning.
- Asking an app's own listener with a made-up event asks the library's too,
  so during a token refresh every page looked unsaved. `appSaysUnsaved`
  waits the refresh out.

## Sentry (`src/report/sentry.ts`, `src/build/sourceMaps.js`)

- Sentry's replay code flushes and attaches the replay to **every** feedback
  event, `includeReplay: false` included. The only way to send feedback
  without spending a replay is not to send it.
- From version 11, everything `dataCollection` leaves unset is collected, the
  IP address included. Check that list when upgrading. `request.url` is not
  covered by it.
- Sentry starts about five seconds into a visit, and a page load's span ends
  with its last child. Without `ignoreResourceSpans`, Sentry's own files are
  that child, and every page looks five seconds slow. LCP is still right,
  because browsers keep that entry for late listeners. Use LCP, not the
  span's duration, to judge a page: Convex's data comes over a WebSocket,
  which the span does not wait for.
- To see what is really sent, point the DSN at a local server and open a page
  in a real browser. The mocks in `sentry.test.tsx` cannot show it.

## Open follow-up (as of 2026-12-01)

A stuck loading spinner (for example after a stale refresh token) has no
escape in the SDK's guards. The hub gained an 8-second "Reload / Sign out"
fallback for this in 2026-10; bringing the same fallback into the SDK for
every app was planned and is not in `main` yet.
