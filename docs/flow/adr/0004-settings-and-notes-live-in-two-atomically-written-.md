# ADR-0004: Settings and notes live in two atomically written JSON files in userData, with notes keyed by realpath plus normalized origin URL

Date: 2026-11-08
Applies to: src/main/persistence/**, src/main/notes/**, src/main/ipc/notesHandlers.ts, src/main/ipc/settingsHandlers.ts

## Status
Accepted

## Relations
- Related to [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md)
- Related to [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md)
- Related to [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md) clause 1
- Amended by [ADR-0026](0026-the-git-boundary-check-finds-remote-url-parsing-ou.md) clause 7
- Related to [ADR-0029](0029-a-note-save-s-result-is-applied-only-if-no-newer-e.md) clause 2
- Related to [ADR-0030](0030-the-settings-list-cap-is-checked-inside-the-settin.md) clauses 1, 2
- Amended by [ADR-0040](0040-repo-groups-live-in-the-settings-file-keyed-by-rea.md) clauses 4, 5, 6
- Related to [ADR-0042](0042-a-card-s-web-page-link-is-built-only-by-remoteurl-.md)
- Related to [ADR-0047](0047-plugins-are-added-only-by-hand-start-disabled-run-.md)
- Amended by [ADR-0056](0056-records-of-jobs-the-user-started-live-in-a-third-a.md) clause 1

## Context
Roots, ignore patterns, sort and filter must persist across relaunch (R-8, R-11). Notes must never be stored inside a repo or affect its git status (R-26). Notes must survive rescans and relaunch (R-27), follow a moved repo (R-28), and be kept as orphans rather than deleted (R-29). The project avoids databases and native modules.

## Decision
1. All persistent state lives in exactly two JSON files under `app.getPath('userData')`: one for settings and one for notes.
2. Each file is written atomically, by writing a temp file and then renaming it.
3. No app data is ever written under a scanned root or a repo.
4. Each note record stores the repo's realpath and its origin URL, normalized with credentials stripped.
5. When a note's realpath is no longer found, the note moves automatically only if exactly one current repo has the same normalized URL.
6. Otherwise the note stays as an orphan, and only an explicit user action deletes it.
7. Remote URLs are parsed in one module, `src/main/git/remoteUrl.ts`, which owns credential stripping and normalization. The notes store calls `stripCredentials` from it before saving a URL and never parses a URL itself.

## Consequences
Setup is minimal, the files are human-readable, and a crash mid-write cannot corrupt them. Every save rewrites the whole file, so this suits only hundreds of notes and needs SQLite later (see ADR-0005). Changing the key or URL normalization would silently orphan existing notes, so any such change needs a migration, and clause 7 keeps that normalization in one place. Moving a repo that has no remote orphans its note, and the user can reattach it from the Orphaned notes view.
