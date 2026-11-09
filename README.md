# Repo Dashboard

A macOS desktop app that lists the git repos under your code folders, with each repo's branch, changes and last commit. It runs on Electron.

## Run the app

You need Node 22 and pnpm 9.

1. Install dependencies:

   ```sh
   pnpm install
   ```

2. Build and launch the app:

   ```sh
   pnpm start
   ```

`pnpm start` bundles the main process, preload and renderer into `dist/` with esbuild, then runs `electron .`.

## Checks

Every change must pass these three commands:

```sh
pnpm install
pnpm run typecheck
pnpm test
```

`pnpm test` runs the Vitest suite and then `pnpm run lint:deps`, described in the next section.

## No network access

The app makes no network requests. It has no setting that turns network access on. [ADR-0002](docs/adr/0002-the-app-makes-no-network-requests-any-future-fetch.md) records this decision. Any future feature that needs the network, such as `git fetch`, must add its own setting that defaults to off.

Three things enforce this:

- **Request filter:** at startup the main process calls `installNetworkLockdown` in `src/main/network.ts`. It cancels every request whose scheme is not `file:`, `devtools:` or `app:`. The app serves its own bundle over `app:`. `test/network.test.ts` checks that the filter cancels `http:` and `https:` requests.
- **Dependency check:** `scripts/check-forbidden-deps.mts` fails if `package.json` or `src/` references an auto-updater, crash reporter, telemetry or analytics package. Besides a list of known vendors, it flags any package whose name contains words such as `analytics`, `telemetry` or `tracker`. It also catches calls to `crashReporter.start` and `autoUpdater`.
- **Window settings:** the window turns off spellcheck, which would download dictionaries. It also blocks new windows and any navigation away from the app bundle at `app://bundle/`. `src/main/bundle.ts` holds these guards and `test/bundle.test.ts` covers them.

The scanner and git runner also never touch the network. See [ADR-0003](docs/adr/0003-main-process-fs-readdir-scanner-streams-repo-names.md) for how the scanner works and [ADR-0001](docs/adr/0001-read-git-state-only-through-allowlisted-read-only-.md) for the git commands the app may run.

## Project layout

| Folder | Runs in | Contents |
| --- | --- | --- |
| `src/main` | Electron main process | App startup, window and request filter |
| `src/preload` | Preload, isolated from the page | `window.repoDashboard`, the only API the renderer can call |
| `src/renderer` | Sandboxed page | The UI |
| `src/shared` | All three | `RepoEntry`, `ScanEvent` and the IPC channel names |

The renderer has no Node access. It reaches the main process only through `window.repoDashboard`, which sends and receives messages on the channels in `IPC_CHANNELS`.
