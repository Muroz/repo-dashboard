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

When you run the app from a terminal this way, the macOS menu bar and Dock may still read Electron. The name comes from the `Info.plist` of the unpackaged Electron binary. The window title reads Repo Dashboard, and so does the packaged `Repo Dashboard.app` described in the next section.

## Build the macOS app

1. Install dependencies:

   ```sh
   pnpm install
   ```

2. Build the app:

   ```sh
   pnpm run package
   ```

The command bundles `dist/`, then calls Electron Forge's packaging API with the settings in `forge.config.ts`. It writes `out/Repo Dashboard-darwin-<arch>/Repo Dashboard.app`, where `<arch>` is `arm64` on Apple silicon and `x64` on Intel. The app holds only `package.json` and `dist/`. It has no auto-updater, and the build adds no developer signature, notarization or installer.

Open the app from `out/`, or move it to `/Applications` first.

### Opening the app the first time

The app carries no developer signature, so macOS blocks it when it arrives from another Mac, for example by download or AirDrop. A copy you built yourself usually opens with a double-click. If macOS says it can't check the app:

1. In Finder, Control-click or right-click the app and choose Open.
2. Choose Open again in the dialog.

If the dialog has no Open button, go to System Settings > Privacy & Security, scroll to the message about Repo Dashboard and choose Open Anyway. macOS remembers the choice.

### How the app finds git

An app opened from Finder gets a short `PATH`: `/usr/bin:/bin:/usr/sbin:/sbin`. The app adds `/opt/homebrew/bin` and `/usr/local/bin` itself, ahead of `/usr/bin`, and keeps only folders that exist. It runs the first `git` it finds there, by absolute path, and never starts a shell to look. `src/main/programPath.ts` builds this search path, and the Open in VS Code action uses it to find `code`.

If the app finds no git, the repo list shows one message instead of an error on every repo. Install git with one of these commands, then choose Refresh:

```sh
xcode-select --install   # Apple's Command Line Tools
brew install git         # Homebrew
```

### Set up git access before Fetch on refresh

Fetch on refresh is off by default. When you turn it on, the app fetches each repo with your own git credentials, but it never asks you for a password or a key's passphrase. Set your credentials up so git can use them without asking:

- **SSH remotes** (`git@github.com:owner/repo.git`): load your key into ssh-agent and keep its passphrase in the macOS Keychain. Run this once; it asks for the passphrase:

  ```sh
  ssh-add --apple-use-keychain ~/.ssh/id_ed25519
  ```

  Then add this block to `~/.ssh/config`, so ssh finds the passphrase in the Keychain after a restart:

  ```
  Host github.com
    AddKeysToAgent yes
    UseKeychain yes
    IdentityFile ~/.ssh/id_ed25519
  ```

  Use your own key's file name and host. Check it the way the app runs ssh:

  ```sh
  ssh -o BatchMode=yes -T git@github.com
  ```

  It should greet you by your GitHub user name.

- **HTTPS remotes** (`https://github.com/owner/repo.git`): store a token in a credential helper in your own git config, such as `osxkeychain`. The app uses the helpers your config sets for the remote's URL, including site-specific ones such as `credential.https://github.com.helper`. Check which helpers apply:

  ```sh
  git config --get-urlmatch credential https://github.com/owner/repo
  ```

If a card still shows a fetch error, see [Fetch troubleshooting](#fetch-troubleshooting).

## Checks

Every change must pass these three commands:

```sh
pnpm install
pnpm run typecheck
pnpm test
```

`pnpm test` runs the Vitest suite, then `pnpm run lint:deps`, `pnpm run lint:git` and `pnpm run lint:styles`. The next two sections describe the first two lint checks.

Vitest runs two projects. `unit` runs every other test in Node or jsdom. `layout` runs the `*.layout.test.tsx` files in headless Chromium, because they measure real element sizes, such as a skeleton's height against its loaded content ([ADR-0019](docs/flow/adr/0019-loading-placeholders-reserve-the-loaded-size-and-o.md)). Install that browser once per machine:

```sh
pnpm exec playwright install --only-shell chromium
```

`pnpm run test:e2e` builds the app and runs the Playwright specs in `e2e/` against it. `e2e/layoutShift.spec.ts` fails if a list entry or the Refresh control moves during a scan or a Refresh ([ADR-0019](docs/flow/adr/0019-loading-placeholders-reserve-the-loaded-size-and-o.md) clause 8, as amended by [ADR-0022](docs/flow/adr/0022-the-layout-shift-test-lives-in-the-playwright-specs.md)).

### Visual baselines

`e2e/visual.spec.ts` opens six main views in the Light and Dark themes: the Repos list, a repo page, a plugin page of the example plugin, a job page, the Jobs view and Settings. On every platform it checks text contrast on each view. On macOS it also compares each view with a baseline screenshot in `e2e/visual.spec.ts-snapshots/` ([ADR-0073](docs/flow/adr/0073-one-e2e-visual-spec-checks-text-contrast-and-macos.md)).

- Baselines exist only for macOS. On Linux and Windows the spec skips the screenshot comparison and still checks contrast.
- The only way to update the baselines is this command, run on a Mac with `E2E_HIDDEN_WINDOW` unset:

  ```sh
  pnpm run test:e2e:update-visual
  ```

- Commit the new PNG files in the same change as the code that changed the views. Reviewers check them there as an image diff.
- `pnpm run test:e2e:headed` never records baselines. With the window shown, the spec fails on a missing baseline instead of writing it.

## Read-only git

The app reads git state by running the system `git` binary, and only through `runGit` in `src/main/git/runGit.ts`. [ADR-0001](docs/flow/adr/0001-read-git-state-only-through-allowlisted-read-only-.md) records this decision.

- **Allowlist:** `src/main/git/allowlist.ts` lists the exact argument lists `runGit` accepts: `status --porcelain=v2 --branch`, `log -1 --format=…`, `remote -v`, `worktree list --porcelain` and a few `rev-parse` flags. It also accepts one capped ranged log, `log --no-show-signature --format=<COMMIT_LOG_FORMAT> --max-count=<1 to 100> <range>`, where the range is `@{upstream}..HEAD` or `HEAD..@{upstream}` ([ADR-0010](docs/flow/adr/0010-the-read-only-allowlist-accepts-a-capped-log-of-th.md)). Only the commit list that opens from a card's ahead or behind count runs it; a scan never does. For [Network access](#network-access), it accepts `fetch --quiet --no-recurse-submodules <remote>`, where the remote name matches `^[A-Za-z0-9._-]+$`, does not start with `-` and is not `.` or `..`, plus `config -z --system --get-urlmatch credential <url>` and the same with `--global` for an `https://` remote URL, which `runGit` runs outside any repo ([ADR-0008](docs/flow/adr/0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) clause 3 and [ADR-0036](docs/flow/adr/0036-a-fetch-passes-on-the-credential-helpers-username-.md)). It accepts `credential fill`, never `approve`, `reject` or `store`. The opt-in [issue and pull request counts](#network-access) use `credential fill` to get a password from your own credential helpers. `src/main/git/credentialFill.ts` runs it in a new empty temp folder, with `GIT_CEILING_DIRECTORIES` set to that folder's parent, only your own helpers, username and useHttpPath for the URL, and every prompt off: `GIT_TERMINAL_PROMPT=0`, an empty `GIT_ASKPASS` and `core.askPass`, and `SSH_ASKPASS_REQUIRE=never` ([ADR-0044](docs/flow/adr/0044-counts-requests-get-credentials-from-git-credentia.md)). `runGit` refuses anything else, including global options such as `-c`, before it spawns a process.
- **Binary:** `runGit` spawns git by the absolute path `locateGit` returns, searching the folders listed in [How the app finds git](#how-the-app-finds-git).
- **Environment:** `runGit` drops inherited `GIT_*` variables and sets `GIT_OPTIONAL_LOCKS=0`, so `git status` never writes to `.git`. It also sets `GIT_TERMINAL_PROMPT=0`, so git fails instead of waiting for a password the app can't type. It sets `GIT_NO_LAZY_FETCH=1`, so from git 2.45 git never fetches a missing object on its own, whatever the transport ([ADR-0012](docs/flow/adr/0012-rungit-sets-git-no-lazy-fetch-so-a-remote-helper-c.md)). It sets `PATH` to the same search path, so git finds its helper programs.
- **No repo commands:** the app treats every scanned repo as hostile, and a repo's own config can name commands that read-only git commands then run. [ADR-0006](docs/flow/adr/0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md) keeps the full list of these paths. `runGit` adds options that a repo's config cannot override:
  - `-c core.fsmonitor=` on every call, so `git status` runs no fsmonitor hook.
  - `-c log.showSignature=false` on every call, so `git log` never runs `gpg.program`.
  - `-c protocol.allow=never` and `-c protocol.<name>.allow=never` for each built-in transport, on every call. A repo can mark a remote as a promisor, so git fetches any object it lacks from that remote, through a transport that can run `core.sshCommand` or another program the repo names. With every transport off, that fetch fails before it connects ([ADR-0011](docs/flow/adr/0011-rungit-blocks-every-transport-so-a-promisor-remote-c.md)).
  - For `git status`, `-c filter.<name>.clean=` plus the matching `smudge`, `process` and `required=false` overrides for each filter driver the repo defines. A filter driver is a `[filter "<name>"]` config section that names a command.
  - For `git status`, `--ignore-submodules=dirty`, so git never scans a submodule's work tree and never runs filters from the submodule's own config. Status still shows a submodule whose HEAD differs from the commit the superproject records.
  - For `git fetch`, `runGit` swaps the all-transports block for `-c protocol.allow=never` plus `always` for `https`, `ssh` and `git`. It also sets `core.sshCommand=ssh -o BatchMode=yes`, empties `core.gitProxy`, `core.askPass` and `core.alternateRefsCommand`, pins `remote.<remote>.uploadpack` to `git-upload-pack`, points `core.hooksPath` at `/dev/null`, turns off `gc.auto` and `maintenance.auto`, and replaces the helper list with `credential.helper=` followed by the helpers your own system and global config set for the remote's URL. It also passes your `credential.useHttpPath`, or `false`, and your `credential.username` when you set one. The app looks these up again for every fetch ([ADR-0036](docs/flow/adr/0036-a-fetch-passes-on-the-credential-helpers-username-.md)). The environment adds `SSH_ASKPASS_REQUIRE=never`, `GIT_ALLOW_PROTOCOL=https:ssh:git` and an empty `GIT_PROXY_COMMAND`. The two variables beat repo config where a `-c` option does not ([ADR-0013](docs/flow/adr/0013-a-fetch-sets-git-allow-protocol-and-git-proxy-comma.md)). `test/integration/fetch.integration.test.ts` plants a program behind each of these settings in a real repo and checks that a fetch runs none of them.
- **Config reads:** to find filter driver names, `src/main/git/repoFilters.ts` reads the repo's `config` and `config.worktree` files and their includes with `fs.readFile`. This is the one place the app reads git files without the `git` binary. ADR-0006 clause 7 allows it, as an amendment to ADR-0001 clause 6.
- **Errors:** `runGit` never rejects. It resolves to `{ ok: false, error }`, where `error.kind` is `rejected`, `not_found`, `exit` or `spawn`, and `error.stderr` holds git's output. The scan turns `not_found` into a `GitNotFoundError`, stops its git jobs and sends one `scanError` event.
- **Boundary check:** `scripts/check-git-boundaries.mts` (`pnpm run lint:git`) fails if `package.json` lists a git library such as `nodegit` or `simple-git`, or if any code file in the repo other than `runGit.ts` imports `child_process`. `CHILD_PROCESS_ALLOWED` in that script lists the exempt files, such as `test/run-git.test.ts`, which builds a fixture repo with real git, and `test/integration/fetch.integration.test.ts`, which serves hostile repos over `git://` with `git daemon`. The script also fails if any non-test file other than `src/main/hosts/hostCounts.ts` imports `src/main/git/credentialFill.ts` (ADR-0044 clause 1).

To allow a new git command, add its exact shape to the allowlist. Confirm that it never writes to the repo and that ADR-0006 closes every path through which it could run a program a repo names.

## Network access

Two settings let the app use the network, and both are off by default: Fetch on refresh and Show issue and pull request counts. [ADR-0002](docs/flow/adr/0002-the-app-makes-no-network-requests-any-future-fetch.md) requires every network feature to sit behind its own setting that defaults to off. [ADR-0008](docs/flow/adr/0008-git-fetch-runs-only-when-the-user-turns-on-fetch-o.md) defines the first and [ADR-0043](docs/flow/adr/0043-issue-and-pull-request-counts-contact-only-github-.md) the second.

With both off, the app makes no network requests. With Fetch on refresh on, each scan runs `git fetch --quiet --no-recurse-submodules <remote>` in each repo that has a remote, before reading its status:

- **What it contacts:** the remote the card shows, which is `origin`, or else the alphabetically first remote, over `https`, `ssh` or `git` only. A linked worktree shares its main repo's remote-tracking refs, so it gets no fetch of its own.
- **What it writes:** remote-tracking refs, `FETCH_HEAD` and objects under the repo's `.git` folder. It never changes the work tree, the index or a local branch.
- **Limits:** the fetch runs inside the scan's pool of 8 jobs and stops after 20 seconds. A failed or stopped fetch shows its error on that card, and the card still shows the repo's details.
- **Credentials:** ssh runs in batch mode and git never prompts, so a remote that needs a password or passphrase you haven't stored fails with an error. For an `https://` remote, the app passes on the credential helpers, `username` and `useHttpPath` your own system and global config set for that URL, and never one a repo adds. [Set up git access before Fetch on refresh](#set-up-git-access-before-fetch-on-refresh) shows how to store them.
- **Refused repos:** the app skips the fetch, and says why on the card, when a repo's own config sets any `http.*` key, a `proxy` key such as `remote.origin.proxy`, or a `credential.username` or `credential.useHttpPath` key. Such a key could turn off certificate checks, send the fetch through a proxy, write a cookie file outside `.git` or pick which account your credentials serve. Set these keys in your global config instead. [ADR-0014](docs/flow/adr/0014-a-fetch-is-refused-when-the-repo-s-config-sets-an-http.md) records this rule.

The fetch runs in a `git` child process, outside the app's window, so the request filter below never sees it.

With Show issue and pull request counts on, each scan asks `https://api.github.com` or `https://gitlab.com/api/v4` for the open issue and pull request counts of each repo hosted there. `src/main/hosts/hostCounts.ts` makes these requests after the repo's git details arrive, outside the scan's pool, so a slow host never holds up the scan. Each card shows its counts as buttons that open the host's issue and pull request lists, or "Counts unavailable" when a request fails. A new scan clears the last one's counts.

Three things block every other request:

- **Request filter:** at startup the main process calls `installNetworkLockdown` in `src/main/network.ts`. It cancels every request whose scheme is not `file:`, `devtools:` or `app:`, except the counts requests described above. The app serves its own bundle over `app:`. `test/network.test.ts` covers the filter.
- **Dependency check:** `scripts/check-forbidden-deps.mts` fails if `package.json` or `src/` references an auto-updater, crash reporter, telemetry or analytics package. Besides a list of known vendors, it flags any package whose name contains words such as `analytics`, `telemetry` or `tracker`. It also catches calls to `crashReporter.start` and `autoUpdater`.
- **Window settings:** the window turns off spellcheck, which would download dictionaries. It also blocks new windows and any navigation away from the app bundle at `app://bundle/`. `src/main/bundle.ts` holds these guards and `test/bundle.test.ts` covers them.

The app ships its font, Inter, inside the bundle. `src/renderer/assets/fonts/fonts.css` loads the `.woff2` files beside it, and the page's `font-src 'self'` policy blocks any hosted font. [ADR-0018](docs/flow/adr/0018-inter-ships-as-local-font-files-inside-the-app-bun.md) records this rule. After you upgrade `@fontsource/inter`, run `pnpm exec tsx scripts/copy-inter-fonts.mts` to refresh the files.

The main process also turns down every browser permission, such as camera, microphone, notifications and geolocation. `denyAllPermissions` in `src/main/permissions.ts` sets both of the default session's permission handlers to deny, before the first window opens.

Apart from the opt-in fetch and counts, a scan never touches the network. See [ADR-0003](docs/flow/adr/0003-main-process-fs-readdir-scanner-streams-repo-names.md) for how the scanner works and [ADR-0001](docs/flow/adr/0001-read-git-state-only-through-allowlisted-read-only-.md) for the git commands the app may run.

## Plugins

A plugin is a separate program that adds its own views to the app. You add each plugin by hand, and it stays off until you enable it from its review screen ([ADR-0047](docs/flow/adr/0047-plugins-are-added-only-by-hand-start-disabled-run-.md)).

An enabled plugin runs outside the rules in [Read-only git](#read-only-git) and [Network access](#network-access). Those rules cover the app's own processes: the main process, the window and every git and shell process the app starts. A plugin's own process, and any program it starts, can use the network and run commands in your repos with your full user rights. The review screen tells you this before you enable the plugin. [ADR-0048](docs/flow/adr/0048-the-network-and-read-only-lockdowns-bind-the-app-s.md) records this decision.

## Fetch troubleshooting

With Fetch on refresh on, a card shows an error when its repo's fetch fails. The card still shows the repo's details from your local copy.

| The card says | What it means | What to do |
|---|---|---|
| SSH couldn't use your key for this remote. Adding the key to ssh-agent fixes this. | ssh had no key it could use without asking for a passphrase, and the remote answered `Permission denied (publickey)`. The details toggle shows git's own lines. | Load the key into ssh-agent with `ssh-add --apple-use-keychain ~/.ssh/id_ed25519` and add the `~/.ssh/config` block in [Set up git access before Fetch on refresh](#set-up-git-access-before-fetch-on-refresh). If `ssh -o BatchMode=yes -T git@github.com` still says `Permission denied (publickey)`, the host doesn't know this key: add the `.pub` file to your account, for example in GitHub under Settings, then SSH and GPG keys. |
| `git fetch failed: fatal: Authentication failed for 'https://…'` | git found no stored credential for this HTTPS remote, or the stored token expired. | Check `git config --get-urlmatch credential <the remote's URL>` names a helper. Then run `git fetch` once in a terminal in that repo, so the helper stores a fresh token. |
| `git fetch failed: fatal: could not read Username for 'https://…'` | No credential helper applies to this URL, and the app won't prompt. | Add a helper to your global config, such as `git config --global credential.https://github.com.helper osxkeychain`, then fetch once in a terminal. |
| `git fetch failed: … Host key verification failed` | ssh doesn't know the host's key yet, and batch mode won't ask you to accept it. | Run `ssh -T git@<host>` once in a terminal and accept the key. |
| `git fetch skipped: …` and a config key | The repo's own config sets a key the app won't fetch with, such as `http.sslVerify` or `credential.username`. | Remove the key from the repo's `.git/config` and set it in your global config instead, if you need it. |
| `git fetch skipped: the app can't fetch a remote named …` | The remote's name has characters the app doesn't pass to git. | Rename the remote with `git remote rename`, using letters, digits, `.`, `_` and `-`. |
| `git fetch failed: git fetch was stopped after 20 seconds` | The fetch took longer than 20 seconds, so the app stopped it. | Check your network or VPN; the next Refresh tries again. |

The app never runs a program a repo's config names, so a repo that relies on a custom `core.sshCommand`, a proxy or a credential helper set in its own config can't fetch in the app. Set those in your global config instead.

## Saved settings and notes

The app keeps all its state in two JSON files in Electron's `userData` folder: `settings.json` and `notes.json`. [ADR-0004](docs/flow/adr/0004-settings-and-notes-live-in-two-atomically-written-.md) records this decision. The code lives in `src/main/persistence`, and `test/persistence.test.ts` covers it.

The `userData` folder is `~/Library/Application Support/repo-dashboard`, named after the package. `src/main/appIdentity.ts` pins it there before it renames the app to Repo Dashboard, so the rename moves no saved data.

- **Atomic writes:** `writeJsonAtomic` writes a temp file next to the target, fsyncs it and renames it over the target. A crash mid-save leaves the old file whole.
- **Defaults:** when `settings.json` is absent, the app uses one root, `~/Coding`, and the default skip list. The skip list names folders the scanner skips, such as `node_modules`, `__pycache__` and `.venv`. Once the file exists, the app uses it as saved, so an empty root list stays empty.
- **Unreadable files:** a file that fails to parse, or has the wrong shape, moves to `<name>.corrupt-<timestamp>`, and the app starts from defaults. You can open the backup to recover its contents.
- **No writes elsewhere:** both stores check that the target sits inside `userData` before every write, and no store method takes a path.

### Note text

A note's `text` field holds Markdown. The card edits it with a Tiptap rich text editor, and both the editor and the read-only view build on `noteExtensions` in `src/renderer/notes/extensions.ts`. That setup keeps a note safe and its text stable:

- **Supported elements:** bold, italic, headings 1 to 3, bulleted, numbered and task lists, links, inline code and code blocks.
- **Plain-text notes:** each newline is a line break, so a note written before Markdown support shows its lines as typed. The editor reports a change only after a real edit, so a note you open and close is never rewritten.
- **No raw HTML or images:** HTML in a note stays text, and `![alt](url)` shows as a link, so a note loads nothing (ADR-0002 clause 1).
- **Links:** a click on a link never moves the window. The renderer sends http, https and mailto links over `notes:openExternal`, and main checks the scheme again before it calls `shell.openExternal`. The window also blocks every navigation and new window.

### Matching notes to repos after a scan

A note belongs to a repo by its realpath, the repo folder's path with symlinks resolved. Repos move, so after every scan the main process runs `reconcileNotes` in `src/main/notes/reconcile.ts` over all notes, before it sends `scanFinished`. The renderer then loads the notes again. A note the step can't match gets `orphaned: true`, so the UI can show it apart.

1. If the scan found the note's realpath, the note stays. Its last known path and remote take the scan's values, and any orphaned flag clears.
2. If not, the note moves to the one repo whose origin URL, normalized by `normalizeRemoteUrl` in `src/main/git/remoteUrl.ts`, equals the note's. Its realpath and last known path take that repo's values.
3. Otherwise the note gets `orphaned: true` and keeps its old paths. A later scan can still match it.

The step never deletes a note, and it prefers an orphan to a guess. A note does not move when another note already has that repo's realpath, or when a second unmatched note would also move to it. It also does not move when the scan could not read some repo's remote, since that repo could be a second match.

A scan that could not read part of the disk does not orphan the notes there:

- **Every root failed:** when each configured root ended with a root error, for example because its drive is unmounted, reconciliation skips and changes no note.
- **Some roots or folders failed:** a note whose last known path or realpath lies under a root or folder the scan could not read stays exactly as it was.

The store saves the result with the same atomic write, and only when a note changed. `src/main/notes/reconcile.test.ts` and `src/main/notes/reconcileAfterScan.test.ts` cover these rules.

Repo group memberships, stored in `settings.json`, follow a moved repo in the same step (ADR-0040 clause 6). `placeRecords` in `src/main/notes/reconcile.ts` holds the matching rule both use. A membership whose realpath is gone moves to the one matching repo and keeps its group. Any other membership stays stored as it is, so its repo shows as Ungrouped until a later scan finds it. The settings store writes the result once, in its write queue, before the main process sends `scanFinished`.

## Project layout

| Folder | Runs in | Contents |
| --- | --- | --- |
| `src/main` | Electron main process | App startup, window, request filter, the git runner in `src/main/git` and the settings and notes stores in `src/main/persistence` |
| `src/preload` | Preload, isolated from the page | `window.repoDashboard`, the only API the renderer can call |
| `src/renderer` | Sandboxed page | The UI |
| `src/shared` | All three | `RepoEntry`, `ScanEvent` and the IPC channel names |

The renderer has no Node access. It reaches the main process only through `window.repoDashboard`, which sends and receives messages on the channels in `IPC_CHANNELS`.
