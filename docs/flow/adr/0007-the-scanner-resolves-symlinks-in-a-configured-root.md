# ADR-0007: The scanner resolves symlinks in a configured root path, and none below it

Date: 2026-11-28
Applies to: src/main/scan/**

## Status
Accepted

## Relations
- Amends [ADR-0003](0003-main-process-fs-readdir-scanner-streams-repo-names.md) clause 1: the scanner follows symlinks in the root path the user configured, but still follows none below the root.

## Context
ADR-0003 clause 1 says the scanner never follows symbolic links. Read literally, that also covers the root path itself. Many real roots go through a symlink. On macOS, `/tmp` and `/var` are symlinks into `/private`, and users often link a folder such as `~/Coding` to another disk. Refusing those roots would make the scanner fail on common setups.

The rule exists because scanned folders can hold repos the user didn't write, and a link inside them could lead the scanner anywhere. The root path is different: the user typed it in settings, so following it reads only what the user chose.

## Decision
1. The scanner resolves the configured root path with `realpath`, including a symlink at the root itself or at any folder above it, and walks the folder it resolves to.
2. Below the root, the scanner never enters a symlink. If a folder below the root resolves anywhere other than its root's real path plus its relative path, the scanner skips it and reports an error for that folder.
3. Repos found under a symlinked root report the path as reached through the link and the realpath as resolved, and the scanner dedupes them by realpath as ADR-0003 clause 2 says.

## Consequences
Roots that pass through a symlink work, and a root given twice, once through a link, lists each repo once. A user can still point a root at a folder they didn't write, but that is their explicit choice in settings. The scanner must check each folder's real path after it reads the folder, which costs a `realpath` and an `lstat` per folder.
