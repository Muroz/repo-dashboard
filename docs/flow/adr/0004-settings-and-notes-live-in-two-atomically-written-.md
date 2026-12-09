---
status: accepted
date: 2026-11-08
applies-to: [src/main/persistence/**, src/main/notes/**, src/main/ipc/notesHandlers.ts, src/main/ipc/settingsHandlers.ts]
relations:
  - kind: related-to
    adr: ADR-0003
  - kind: related-to
    adr: ADR-0005
  - kind: related-to
    adr: ADR-0017
    clauses: [1]
  - kind: amended-by
    adr: ADR-0026
    clauses: [7]
  - kind: related-to
    adr: ADR-0029
    clauses: [2]
  - kind: related-to
    adr: ADR-0030
    clauses: [1, 2]
  - kind: amended-by
    adr: ADR-0040
    clauses: [4, 5, 6]
  - kind: related-to
    adr: ADR-0042
  - kind: related-to
    adr: ADR-0047
  - kind: amended-by
    adr: ADR-0056
    clauses: [1]
---

# Settings and notes live in two atomically written JSON files in userData, with notes keyed by realpath plus normalized origin URL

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
