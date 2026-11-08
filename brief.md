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
- Read-only towards repos: the app never runs a git command that changes a repo (no fetch, pull, checkout or commit in the first release).
- Scanning about 100 repos should feel fast: the list appears in a few seconds, with git details filling in as they load.
- No cloud services, telemetry or accounts.

## Success

- Every git repo under `~/Coding`, nested ones included, shows up after one scan, and folders I configured to ignore don't.
- Branch, worktrees and dirty state match what `git status` and `git worktree list` report.
- Opening a repo in VS Code takes one click.
- Notes are still there after restarting the app and after a rescan.
- I open this app instead of a terminal when I want to know "what was I doing in that repo?"

## Later, not the first release

- File watching so entries update without a manual refresh.
- Running `git fetch` to refresh ahead and behind counts.
- Tags or groups for repos, and pinning favourites.
- Opening in editors other than VS Code.
