# PRD

## Brief
# Brief: local dashboard for my repos

I keep dozens of git repos under `~/Coding`, some nested inside other folders (for example `~/Coding/projects/foo`). I want a desktop app that lists them all in one place, shows the state of each at a glance and opens any of them in VS Code with one click. It also holds my own high-level notes about each repo, kept in the app and never written into the repo.

## Users

One user: me, a developer on macOS. No accounts, no sharing, no network sync. The app runs locally and works offline.

## Core flows

1. **Discover repos.** On launch, and when I ask for a refresh, the app scans the configured root folders recursively and finds every git repo, including nested ones. It skips `node_modules`, build output and other heavy folders, and it doesn't descend into a repo's `.git` folder.
2. **Configure scan paths.** I can add and remove root folders (default: `~/Coding`) and add ignore patterns. Settings persist between launches.
3. **Browse the dashboard.** Each repo appears as an entry with:
   - name and path
   - current branch, and whether the HEAD is detached
   - git worktrees attached to the repo, with the branch and path of each
   - uncommitted changes: count of modified, staged and untracked files
   - ahead and behind counts against the upstream branch, when one exists
   - last commit: message, author and relative date
   - remote URL
   - detected project type, for example Node (from `package.json`), Rust (`Cargo.toml`), Python or Go
   I can search by name or path, filter (for example only dirty repos) and sort by name or last commit date.
4. **Open a repo.** One click opens the repo in VS Code (`code <path>`). Secondary actions: reveal in Finder and open a terminal there.
5. **Keep notes.** I can write a free-text note on any entry, for example what the project is for, where I left off or what to do next. Notes live in the app's own storage, keyed so they survive a rescan and a repo moving to a new path when that can be detected (for example by remote URL). They never touch the repo.

## Constraints

- Desktop app for macOS first. Electron is the likely choice, but I am open to lighter options such as Tauri if they fit.
- TypeScript for app code where the stack allows it.
- Styling with StyleX and unstyled primitives such as Radix. No Tailwind or Tailwind-based kits.
- Read-only towards repos: the app never runs a git command that changes a repo (no fetch, pull, checkout or commit in the first release). The second release adds two opt-in exceptions, both off by default: fetch on refresh (R-44) and a fast-forward update (R-43).
- Scanning about 100 repos should feel fast: the list appears in a few seconds, with git details filling in as they load.
- No cloud services, telemetry or accounts.

## Success

- Every git repo under `~/Coding`, nested ones included, shows up after one scan, and folders I configured to ignore don't.
- Branch, worktrees and dirty state match what `git status` and `git worktree list` report.
- Opening a repo in VS Code takes one click.
- Notes are still there after restarting the app and after a rescan.
- I open this app instead of a terminal when I want to know "what was I doing in that repo?"

## From feedback-2026-11-30-design.md, 2026-11-30
- R-49: All colours, type sizes, radii, shadows, motion durations and spacing come from named semantic tokens, using an indigo, cyan and slate palette, rather than values written into individual components. Every view, including the list, cards, Settings, Orphaned notes, Legend and dialogs, uses only these tokens.
- R-50: The app has a light and a dark theme and follows the macOS appearance by default, switching live when the system setting changes. A Light, Dark or System choice in Settings overrides this and is stored with the other settings, so it is unchanged after quitting and relaunching (R-11).
- R-51: Text uses the Inter font, bundled inside the app, at sizes and weights from a defined type scale. The font loads with networking disabled and the app makes no font request (R-30).
- R-52: Each project type badge (R-40) and each upstream state (R-42) has its own semantic colour token with a value for each theme. Up to date uses success, ahead only uses the accent, behind only uses warning, and both ahead and behind uses error, and every badge and state label meets WCAG AA text contrast (4.5:1) in both light and dark themes.
- R-53: Every existing view is restyled on the new tokens with a consistent style for labels, badges, buttons and controls, including visible hover and keyboard-focus states. The views keep their current structure and information, and status label wording (such as Detached, No upstream, No remote, No commits yet and Current worktrees) is unchanged.
- R-54: Loading placeholders for git details, worktree rows, commit lists and note previews reserve the size of the content that replaces them, and the Refresh control keeps its size in its busy state, so no other entry or control moves when content arrives. A card's height changes only when the user expands or collapses a section.
- R-55: Expanding sections (worktree rows, ahead and behind commit lists, note previews) open inline with a short transition from the motion scale and push down only the content below them. When macOS Reduce motion is on, they open without animation.
- R-56: A card's worktree section is titled "Current worktrees" and lists each worktree as one aligned row with columns for its path (shown relative to the repo when inside it, otherwise with ~), branch or Detached, a change summary (Clean or its staged, modified and untracked counts), its upstream state, and its Open, Finder and Terminal actions. Prunable or missing worktrees show that label in place of the change summary and upstream state.
- R-57: Expanding a worktree row shows inline the same details a card shows for a repo: branch or detached state, change counts, upstream counts, last commit and its actions. At most one worktree row per card is expanded at a time.

## From feedback-2026-12-01-quality.md, 2026-12-01
- R-58: A lint check, run with the other lint scripts, fails when any `var(--name)` in a CSS file or an inline style string in a TSX file under `src/renderer` names a custom property that no stylesheet declares. A `var()` fallback does not excuse an undefined name, and a name set only through `style.setProperty` does not count as defined.
- R-59: A lint check, run with the other lint scripts, fails when any file under `src/renderer` outside `src/renderer/assets/fonts/` contains an `@font-face` declaration (ADR-0018).
- R-60: A lint check, run with the other lint scripts, fails when any file under `src/renderer` calls `matchMedia` with `prefers-color-scheme` or references `nativeTheme`.
- R-61: A lint check, run with the other lint scripts, fails when any file under `src/` other than `src/main/git/remoteUrl.ts` uses `new URL(` or `url.parse(` on a git remote value, or contains an scp-style `user@host:path` regex (ADR-0004 clause 7). An allowlist can exempt only `new URL(` and `url.parse(` matches; an scp-style regex is reported in every such file.
- R-62: A stylelint rule under `tools/stylelint`, run with the other lint scripts, fails when a stylesheet removes an outline for a selector that has no matching `:focus-visible` ring, including removal through a math function that resolves to zero. It replaces the T-035 unit test, which is deleted.
- R-63: When a repo's last linked worktree goes away, the app forgets that card's worktree section open state and any expanded worktree row, so when worktrees return the section shows closed until the user expands it. While a repo still has a linked worktree, it keeps its section open state, and an expanded row stays expanded only while its worktree path is in the latest worktree list; an expanded row whose worktree went away is dropped and its detail request cancelled (ADR-0028 clause 3).
- R-64: When saves of a note complete out of order, a success for an older edit never replaces newer confirmed note text, in the editor or in storage.
- R-65: The settings store's write queue enforces the size cap on settings lists (roots and ignore patterns). Concurrent or rapid adds never store a list longer than the cap.
- R-66: When the system git is the Xcode command-line shim and it fails because the Xcode licence has not been accepted, the app reports git as missing, exactly as it does when no git is installed.

## From feedback-2026-12-02-design-and-fetch.md, 2026-12-01
- R-67: A repo card's Reveal in Finder and Open Terminal controls are 32px icon buttons, and each worktree row's Finder and Terminal controls are 28px icon buttons, as in the design. Each button has an accessible label naming its action and shows that action in the R-41 tooltip on hover and on keyboard focus.
- R-68: The header's Settings control is a gear icon button and its Legend control is an info-circle icon button. Each has an accessible label naming its action and shows that action in the R-41 tooltip on hover and on keyboard focus.
- R-69: Every icon is an inline SVG component from a permissively licensed set such as Lucide, vendored under src/renderer and drawn with currentColor so its colour comes from the semantic tokens (R-49). Icons render with networking disabled and the app makes no icon request (R-30).
- R-70: The Theme setting is a radio group of three cards, Light, Dark and System. Each card shows a swatch of that theme, System's swatch is split between the light and dark swatches, and the chosen card is ringed in the accent colour. The swatch colours come from named preview tokens in the tokens file (for example --theme-preview-light-surface and --theme-preview-dark-surface), which have the same values in both themes and are taken from each theme's real tokens.
- R-71: A fetch passes on every credential helper the user's system, global and XDG git config resolves for the remote's URL, including site-specific keys such as credential.https://github.com.helper, along with the matching credential username and useHttpPath values, resolved with `git config --get-urlmatch`. A credential key in the repo's own config is never used (ADR-0006, ADR-0008).
- R-72: When a fetch fails with `Permission denied (publickey)`, the card shows a message saying SSH couldn't use the user's key and that adding the key to ssh-agent fixes it, with git's raw error lines under a details disclosure. Other fetch errors keep their existing message. Every fetch error, this one included, also shows the link to the Fetch on refresh setup help, and the app never prompts for a passphrase.

## From feedback-2026-12-02-groups-and-toolbar.md, 2026-12-02
- R-73: Under the Fetch on refresh setting, Settings shows a short hint that the fetch uses the user's own git credentials without prompting, with a link that opens the bundled README's "Set up git access before Fetch on refresh" section in an in-app dialog. The dialog renders the section from the copy bundled with the app and makes no network request (R-30, ADR-0002), which the unit test test/unit/fetchHelp.test.ts, created by T-059 as ADR-0038 names, checks by rendering the section with networking disabled.
- R-74: Every fetch error a card shows carries a link that opens the same in-app README help dialog as the Fetch on refresh hint in Settings. This covers SSH publickey failures, other auth failures (including HTTPS) and timeouts, under a new ADR that amends ADR-0037.
- R-75: The user can create a named group (such as "Work" or "Side projects"), rename it, delete it, and move a repo into or out of a group, and a repo belongs to at most one group. Deleting a group moves its repos to Ungrouped.
- R-76: The list shows each group as a section with its name that the user can collapse and expand, and repos in no group appear in their own Ungrouped section. Within each section, repos follow the chosen sort, search and filters.
- R-77: Groups and their membership are stored in the settings file with the other settings, keyed by realpath plus normalized origin URL like notes, under an ADR-0004 amendment. They are unchanged after a rescan or relaunch, and a moved repo keeps its group the way a note follows it in R-28.
- R-78: The project-type filter toggles sit on their own row directly under the search bar, not in the toolbar. When the toggles don't fit the window width, they wrap onto more lines.
- R-79: In the toolbar, the space between the "Sort" label and its dropdown comes from a spacing token and is larger than it is now.
- R-80: Each card whose remote URL (R-17) maps to a web page shows a link that opens that page in the user's default browser, built from the remote URL by src/main/git/remoteUrl.ts (R-61) with any embedded credentials removed, so an SSH or scp-style remote opens its https page. A repo with no remote, or a remote that maps to no web page, shows no link, and building the link makes no network request.
- R-81: A Show issue and pull request counts setting, off by default and stored with the other settings, is the only thing that lets the app contact a repo's host for counts, under a new ADR that amends ADR-0002 and names the supported hosts. With it off the app sends no such request, and with it on each request uses the credentials the user's own git config resolves for the remote's URL (as in R-71, never a repo's config) and never prompts.
- R-82: With the counts setting on, a card whose remote is on a supported host shows its counts of open issues and open pull requests, each linking to that list on the host and opening in the default browser. A repo on an unsupported host, or whose request fails or times out, shows no count or an unavailable label on that card without blocking the scan or other cards.

## From feedback-2026-12-03-dropdowns.md, 2026-12-03
- R-83: The toolbar's Sort control and each card's Group control use one shared Select component built on Radix Select (`@radix-ui/react-select`) and styled with StyleX and the semantic tokens (R-49), like the app's other controls. Neither control renders a visible native select or opens the system menu.
- R-84: When closed, the Select matches the app's buttons, with a chevron from the vendored Lucide icons (R-69) and the shared hover and keyboard-focus ring styles.
- R-85: The Select's open list sits on the raised surface with a shadow and rounded corners, highlights the option under the pointer or keyboard, marks the chosen option, and follows the light and dark themes. Opening or closing the list never changes any card's height (R-54).
- R-86: The user can open the Select, move through its options, choose one and close the list using only the keyboard, and typing letters jumps to a matching option. Each Select has a screen-reader label naming what it controls, and group names are shown as plain text, never interpreted as markup.

## From feedback-2026-12-05-plugins-phase-1.md, 2026-12-05
- R-87: A `protocol/` folder at the repo root holds plugin protocol version 0, with a version number separate from the app's, a prose spec, one JSON Schema per verb and per view primitive, and valid and invalid example outputs for each. The app's own tests validate against these schemas and examples.
- R-88: A plugin is any executable that answers protocol verbs as a short-lived process printing JSON. Its `describe` verb returns the plugin's id, name, version, protocol version, contributions, settings fields and declared capabilities (writes files, uses the network, runs commands in your repos).
- R-89: A plugin's `status --view <id> [--repo <realpath>]` verb returns a list of view primitives for that view, and for that repo when `--repo` is given.
- R-90: `protocol/plugin-check` is a standalone Node script that depends only on the schema files, so plugin authors can run it in their own tests at a pinned version. It runs a plugin through `describe` and through `status` for each declared view, checks every output against the schemas, and exits non-zero on any mismatch.
- R-91: In Settings the user can add a plugin by picking an executable, or a folder holding `dashboard-plugin.json`, from any location, including a folder inside a scanned repo. The plugin is stored in the settings file by its absolute path and starts disabled.
- R-92: A plugin can't be enabled until the user confirms a review screen. The screen shows the plugin's name, version, where it appears and its declared capabilities, including whether it uses the network, with a warning that it runs with the user's full rights and that the app can't enforce any of its claims.
- R-93: For a plugin with no `dashboard-plugin.json`, the app first shows the full-rights warning and the executable's path, and runs `describe` only after the user confirms. Nothing from the plugin runs before that confirmation.
- R-94: When the user approves a plugin, the app records a hash of its manifest and its command file. If either hash changes, the app disables the plugin until the user reviews and approves it again.
- R-95: The app loads only plugins the user added by hand in Settings and never discovers or loads a plugin by itself. A plugin or `dashboard-plugin.json` that a scanned repo ships is never loaded unless the user added it by hand and approved it on the review screen.
- R-96: Plugins run only from the main process through one runner. The runner spawns the command with the user's environment, a timeout and an output cap, and validates every output against the protocol schemas.
- R-97: When at least one plugin is enabled, the app reads the user's login shell environment once at launch and passes it to every plugin process, so tools such as node are found when the app opens from Finder or the Dock. With no plugin enabled, the app never reads it.
- R-98: When a plugin times out, exits non-zero, exceeds the output cap or returns output that breaks the schema, its slot or page shows an error card instead of the plugin's content, never a broken page. The rest of the app keeps working.
- R-99: The app calls a plugin only on Refresh, at launch, and when the user opens one of its pages, and never on a timer. Refresh and launch calls share the git pool's concurrency limit.
- R-100: A view declared with `statusOnRefresh: false` is not called on Refresh or at launch. Its card slot shows the last result and its age until the user opens its page.
- R-101: With no plugin enabled, the app behaves exactly as it does without plugin support, spawning no plugin process and showing no plugin slot, page or nav entry. The only exceptions are the one `describe` the user confirms on the full-rights warning while adding a plugin (R-93), and a plugin disabled because its manifest or command hash changed (R-94), which keeps its `repo.card` slot showing the NEEDS_REVIEW error card until the next launch.
- R-102: Each card reserves one fixed-height `repo.card` slot, shared by all enabled plugins, that shows a badge and up to two actions from the first applicable plugin and a +N control for the others. The slot's height never changes (ADR-0019, R-54).
- R-103: In phase 1, an action in a `repo.card` slot can only open one of that plugin's own pages. Any other action target fails schema validation.
- R-104: A `repo.page` contribution is a full page for one repo, opened from its card. A `nav.page` contribution is a top-level page in the nav with a toolbar.
- R-105: A `settings.section` contribution declares form fields that the app draws in Settings and stores with the other settings. Phase 1 has no secret field type, so plugins use their own credentials.
- R-106: Each contribution may declare a `when` rule listing marker files, such as `.flows.yaml`. That contribution shows only on repos containing a listed file.
- R-107: Plugins return data, never UI. The app draws badge (tone and label), stats (label and value pairs), list (grouped items with tone, title, detail and meta), table (columns and rows), code (monospace text with a copy button), diff (unified diff) and document primitives with its own components and semantic tokens (R-49).
- R-108: Every string a plugin returns is shown as plain text and never interpreted as HTML or markup, except Markdown inside a document primitive (R-109).
- R-109: The document primitive's Markdown is parsed by the app in a restricted subset that extends the Fetch on refresh help parser: headings, paragraphs, lists, code blocks, tables, bold, italics and block quotes. Raw HTML is never rendered and images are dropped.
- R-110: A link in a plugin document opens only through the main process, only for https URLs, and only after the user has seen the full URL and confirmed. Any other scheme does not open.
- R-111: A ```mermaid block in a document is drawn by Mermaid bundled in the app, never fetched, with `securityLevel: 'strict'` and no HTML labels. Its colours come from the design tokens, so diagrams follow the light and dark themes.
- R-112: An example plugin under `protocol/examples/` exercises every phase 1 view primitive and contribution point. The app's e2e tests and `plugin-check` run against it, with no dependency on flow-engine or dev-env.
- R-113: A new ADR amends ADR-0002 so its lockdown covers the app's own main and renderer processes, and the network lockdown and offline e2e tests stay unchanged. An enabled plugin is a separate program that may use the network, as its review screen shows.

## From feedback-2026-12-05-scan-timing.md, 2026-12-05
- R-114: A committed benchmark script, created under scripts/ by the scanner upgrade task, runs a refresh of the 100-repo fixture built by e2e/fixtures/buildFixtures.ts. It times the walk and name-streaming phase separately from the git details phase and prints a breakdown of where the refresh spent its time. It is not run by pnpm test.
- R-115 (now R-118, the walk-only 2-second names target is replaced by a 2.5-second whole-refresh scan-end target measured under load; name listing stays covered by R-6 and R-117): After the scanner upgrade, with the 100-repo fixture, repo names and paths are listed within 2 seconds of the scan starting, under the same background load as the failing e2e runs. Only the walk and name streaming are timed, not git details. The upgrade keeps the read-only git rules (R-19, ADR-0001), the placeholder and no-movement rules (R-22) and the layout rules (R-54).
- R-116: The upgrade may change the scanner design that ADR-0003 fixes, for example by moving the walk to a worker thread or starting git details before the walk ends. It may do so only if the benchmark (R-114) shows the walk or main-thread contention is the cost, and only under a new ADR that amends ADR-0003. Otherwise the upgrade tunes the scanner within the current design.
- R-117: The e2e test "lists 100 repos within 3 seconds" fails only when listing takes more than 4 seconds, both before and after the scanner upgrade. A run between 3 and 4 seconds passes but prints a warning that names the ADR-0005 trigger. A new ADR amending ADR-0005 clause 2 records the 4-second check limit and why it was chosen, and keeps 3 seconds as the target that triggers ADR-0005.

## From feedback-2026-12-05-scan-retarget.md, 2026-12-05
- R-118: After the scanner upgrade, a full refresh of the 100-repo fixture reaches scan end, with every repo's git details loaded, within 2.5 seconds, as measured by a `pnpm bench:scan --load` run that reproduces the e2e background load. The target assumes default settings (Fetch on refresh, issue and pull request counts and plugins all off), is recorded by an amendment to ADR-0051 clause 3, and the upgrade keeps the read-only git rules (R-19, ADR-0001), the placeholder and no-movement rules (R-22) and the layout rules (R-54).
- R-119: The scanner upgrade cuts git work per repo only by merging or dropping redundant read-only git calls, for example taking branch, upstream and ahead/behind from one status call and reading the commit and remote together, and leaves the walk unchanged. Every detail field is still read fresh on each refresh, with no earlier result reused in place of a new read (ADR-0001, ADR-0005 clause 7). While a Refresh reads a card's details again, the card keeps showing its last details until this scan's result arrives (R-54).
- R-120: The scanner upgrade sets the git detail pool to a size from 4 to 8, within ADR-0003's 'about 8', choosing the size that gives the fastest `pnpm bench:scan --load` run. Plugin Refresh and launch calls keep sharing that pool's concurrency limit (R-99).

## Later, not the first release

- File watching so entries update without a manual refresh.
- Running `git fetch` to refresh ahead and behind counts.
- Tags or groups for repos, and pinning favourites.
- Opening in editors other than VS Code.


## Requirements
- R-1: On launch the app recursively scans every configured root folder and lists each git repository found, including repos nested inside non-repo folders such as ~/Coding/projects/foo. A folder counts as a repo when it contains a .git directory or a .git file (worktree or submodule pointer).
- R-2: A visible Refresh control re-runs the full scan, adding newly found repos and removing ones that no longer exist without losing their notes. While a scan runs, the control shows a busy state and cannot start a second concurrent scan.
- R-3: The scanner never descends into a repo's .git folder, node_modules, or common build-output folders (default list: dist, build, target, .next, .venv, venv, __pycache__, vendor), nor into folders matching user ignore patterns. Folders matched this way and repos inside them do not appear in the list.
- R-4: The scanner continues descending into a repo's working tree (outside .git and ignored folders) so a repo nested inside another repo is listed as its own entry. By default, linked worktrees are shown under their main repo rather than as separate entries.
- R-5: The scanner does not follow symbolic links by default, so link loops cannot hang a scan, and each repo is listed once even if reachable by several paths.
- R-6: With about 100 repos under the roots, repo names and paths appear within 3 seconds of the scan starting on a warm SSD. Git details then fill in per entry as they load, each entry showing a loading placeholder until its details arrive.
- R-7: If a folder cannot be read or git fails for a repo, the scan continues and the affected entry or root shows an inline error message instead of disappearing or blocking other entries.
- R-8: On first launch the configured roots contain exactly ~/Coding. If that folder does not exist, the app shows an empty state prompting the user to add a root folder.
- R-9: In Settings the user can add a root folder via a native folder picker and remove any listed root. The next scan reflects the change, and duplicate or overlapping roots do not produce duplicate entries.
- R-10: In Settings the user can add and remove ignore patterns, glob-style and matched against folder paths relative to each root (for example **/archive/**). The built-in skip list from R-3 is shown and can be edited.
- R-11: Roots, ignore patterns, and the last chosen sort and filter are stored in the app's local data folder and are unchanged after quitting and relaunching the app.
- R-12: Each entry shows the repo folder name, its path with the home directory abbreviated to ~, and the detected project types: Node (package.json), Rust (Cargo.toml), Python (pyproject.toml, setup.py or requirements.txt), Go (go.mod), Swift (Package.swift or a *.xcodeproj), Java (pom.xml or build.gradle), Kotlin (build.gradle.kts), Ruby (Gemfile), PHP (composer.json), .NET (*.csproj, *.fsproj or *.sln) and Elixir (mix.exs). Repos with no marker file show no type badge, and repos with several marker files show every matching type.
- R-13: Each entry shows the current branch name, matching git status. When HEAD is detached, the entry shows a Detached label and the short commit hash instead of a branch name.
- R-14: Each entry shows separate counts of staged, modified (unstaged), and untracked files, matching git status --porcelain for that repo. A file both staged and modified counts in both, and a repo with all counts at zero is shown as clean.
- R-15: When the current branch has an upstream, the entry shows ahead and behind counts against the locally known upstream ref without fetching, and a hint that counts reflect the last fetch. With no upstream or a detached HEAD, it shows No upstream.
- R-16: Each entry shows the subject line, author name, and relative date (for example 3 days ago) of the HEAD commit, with the absolute date on hover. A repo with no commits shows No commits yet.
- R-17: Each entry shows the URL of the origin remote, or of the first remote alphabetically if origin is absent, with any embedded credentials hidden. A repo with no remotes shows No remote.
- R-18: Each entry lists its linked worktrees with each one's path and branch (or detached state), matching git worktree list. Entries with no linked worktrees show no worktree section, and prunable or missing worktrees are labelled as such.
- R-19: The app runs only read-only git commands (such as status, rev-parse, log, worktree list, remote) and never runs fetch, pull, checkout, commit, or any command that changes repo state or files. Running the app and scanning leaves every repo's git status and file modification times unchanged, apart from git's own index-refresh behaviour, which the app suppresses via GIT_OPTIONAL_LOCKS=0. Exceptions, both opt-in: R-43 (ADR-0009) and R-44 (ADR-0008). A plugin the user enabled is a separate program that may run its own commands in repos, as its review screen shows (R-92).
- R-20: A search box filters the list as the user types to entries whose name or path contains the query, case-insensitive. Clearing the box restores the full list.
- R-21: A filter control can restrict the list to repos with any staged, modified, or untracked files. It combines with search, and the count of shown versus total repos is visible.
- R-22: The user can sort the list by name (A–Z, the default) or by last commit date (newest first). Name order uses the name alone, so details arriving never move an entry. Last-commit order re-sorts only when a scan ends, and repos with no commits or failed git calls sort to the end. While a scan or Refresh runs, no shown entry moves. A first scan shows placeholder rows until it has found every repo, then shows the whole list at once. Repos a Refresh finds join the list when it ends.
- R-23: A single click on an entry's primary Open button opens the repo folder in VS Code, equivalent to running code <path>. If the code command or VS Code cannot be found, the app shows an error explaining how to install the shell command.
- R-24: Each entry offers secondary actions to reveal the repo folder in Finder and to open Terminal.app with its working directory set to the repo path. Each worktree row offers the same three actions for its own path.
- R-25: Each entry has a plain-text note field that the user can view and edit inline. Edits save automatically within one second of typing stopping, and entries with a note show a preview or indicator in the list.
- R-26: Notes are stored only in the app's local data folder, never inside any repo, and creating or editing a note leaves git status of that repo unchanged.
- R-27: A note written on an entry is still shown on the same entry after a rescan and after quitting and relaunching the app.
- R-28: When a repo with a note disappears from its old path and a repo with the same normalized origin URL appears at a new path, the note attaches to the new entry. If several repos share that URL, the note is not moved automatically and is listed as orphaned instead.
- R-29: Notes whose repo is no longer found are kept, not deleted, and are listed in an Orphaned notes view showing the last known path and remote. From there the user can reattach a note to an existing entry or delete it.
- R-30: With networking disabled, every MVP feature works, and the app's own processes make no network requests, including analytics, crash reporting, or update checks. The only exceptions are the opt-in Fetch on refresh (R-44) and issue and pull request counts settings, both off by default; with networking disabled and counts on, cards show counts as unavailable and everything else works. A plugin the user enabled is a separate program that may use the network (R-113).

## Second release, from QA on 2026-11-30
- R-40: A filter control restricts the list to repos of one or more project types, and lists only the types found in the scanned repos. The list of types updates only when a scan ends, so no toggle appears or moves while repos stream in (R-54). A saved type that no scanned repo has stays shown as a selected toggle until the user clears it. The filter combines with search and the Has changes filter, and the choice persists like the other filters. Each type's badge, including Swift, Java, Kotlin, Ruby, PHP, .NET and Elixir, has its own colour from a semantic token (R-52), the same in the filter and on every card.
- R-41: The app explains its status terms: branch name, Detached, Clean, staged, modified, untracked, ahead, behind, No upstream, No remote, remote compared with upstream, prunable and missing. Each term shows a short explanation on hover or keyboard focus, and a Legend view lists them all.
- R-42: A card's upstream state shows in colour: up to date, ahead only, behind only, and both ahead and behind. The colour never stands alone: the counts and a text label stay.
- R-43: With an opt-in setting on, a branch that is only behind its upstream and has no staged or modified files offers an Update action. It runs a fast-forward after the user confirms, and refuses any other case (ADR-0009). It also refuses when the repo's config puts the work tree in any folder other than the repo's own, including a subfolder of the scanned folder (ADR-0016 as amended).
- R-44: With an opt-in setting on, every Refresh fetches each repo's remote before reading its status, so ahead and behind counts are current. A fetch that fails or times out shows on that card and doesn't stop the scan (ADR-0008).
- R-45: Clicking a card's ahead or behind count lists those commits, each with its short hash, subject, author and date (ADR-0010).
- R-46: Notes are edited in a rich text editor (bold, italic, headings, lists, checkboxes, links, code) and stored as Markdown, so notes written before keep working. The whole note can be read in a dialog, not only the first line.
- R-47 (now R-56, worktree section reworked into aligned rows with inline details (see also R-57); title kept): A card's worktree section is titled "Current worktrees". Each worktree row expands to show the same details a card shows for a repo: branch or detached state, change counts, upstream counts, last commit and its actions.
- R-48: The app calls itself Repo Dashboard in its window title, its menu and the Dock. When it runs from a terminal during development, the macOS menu name may still read Electron, and the README says so.

## Later
- R-31: Each entry offers a refresh action that reloads only that repo's git details without rescanning the roots.
- R-32: Entries update their git details automatically within a few seconds of changes in the repo, and new or removed repos under roots appear or disappear, all without a manual refresh.
- R-33 (now R-44, as fetch on refresh): The user can run git fetch for one or all repos to update ahead and behind counts. This is the only write-like git operation and is triggered explicitly by the user.
- R-34: The user can assign tags to repos and filter the list by tag, with tags stored in app storage alongside notes. Tags do not group the list; grouping is done by repo groups.
- R-35: The user can pin repos so they appear at the top of the list regardless of sort order, and pins persist across restarts and rescans.
- R-36: The user can choose a default editor other than VS Code (for example Cursor, Zed, or a custom command), and the primary Open action uses it.
- R-37: The user can choose which terminal app (Terminal, iTerm2, Ghostty, Warp) the Open terminal action uses. The default is Terminal.app.
- R-38: The user can focus search with Cmd+F, move through entries with arrow keys, and open the selected repo in the editor with Enter.
- R-39 (now R-46): Notes can be written in Markdown and are shown rendered when not being edited.

## Architecture
A single Electron app (TypeScript, React, StyleX, Radix) whose main process walks the roots with Node's fs.readdir (no symlink following, realpath dedupe, built-in skip list plus picomatch ignore globs) and streams repo names and paths to the UI over IPC. A small worker pool, limited to about 8 at once, then shells out to the system git with GIT_OPTIONAL_LOCKS=0 using only read-only commands (status --porcelain=v2 --branch, log -1, remote -v, worktree list --porcelain) and pushes details to the UI per entry as each one finishes. Settings and notes live in two atomically written JSON files in app.getPath('userData'), with notes keyed by real path plus a normalized origin URL for move detection and the Orphaned notes view, and actions call `code`, `open -R` and `open -a Terminal`. A documented scaling path, not built in the MVP, lists upgrades and what triggers each: fdir and a worker-thread scanner with batched streaming once repos reach the thousands or the 3-second listing target is missed; fewer git calls per repo once process spawning dominates refresh time; a git-result cache keyed by .git/index, HEAD and refs mtimes for repeat refreshes at that scale; SQLite with versioned migrations once notes reach the thousands or a feature needs queries or history; and a zod-validated typed IPC contract plus a GitSource interface once file watching or opt-in fetch is added.