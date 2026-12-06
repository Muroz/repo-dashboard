# ADR-0041: Project types are detected from a fixed marker-file table, and the type filter lists only detected types, updated when a scan ends

Date: 2026-12-02
Applies to: src/main/project/**, src/renderer/components/TypeFilter.tsx, src/renderer/selectors/**

## Status
Accepted

## Relations
- Related to [ADR-0017](0017-every-style-value-comes-from-semantic-tokens-in-on.md)
- Related to [ADR-0019](0019-loading-placeholders-reserve-the-loaded-size-and-o.md)
- Related to [ADR-0006](0006-scanned-repos-are-untrusted-git-never-runs-a-progra.md)
- Related to [ADR-0049](0049-plugins-return-data-that-the-app-draws-as-fixed-pr.md)

## Context
Reworded R-12 adds Swift, Java, Kotlin (its own badge), Ruby, PHP, .NET and Elixir, each detected from fixed marker files (Q5 option A). Reworded R-40 makes the filter list only the types found in scanned repos. That list updates only when a scan ends, because R-54 forbids controls moving while repos stream in (Q6 option A). A saved type that no scanned repo has stays shown as a selected toggle until the user clears it. Each type needs its own badge token (ADR-0017 clause 5, R-52). Without a decision, a contributor could add types to the filter live during a scan. They could silently drop a saved selection, keep a second hard-coded type list that drifts from detection, or read the contents of marker files from a hostile repo.

## Decision
1. The `ProjectType` union is defined once, in `src/shared/types.ts`. Its marker table is defined once, in `src/main/project/detectProjectTypes.ts`. Node: `package.json`. Rust: `Cargo.toml`. Python: `pyproject.toml`, `setup.py` or `requirements.txt`. Go: `go.mod`. Swift: `Package.swift` or `*.xcodeproj`. Java: `pom.xml` or `build.gradle`. Kotlin: `build.gradle.kts`. Ruby: `Gemfile`. PHP: `composer.json`. .NET: `*.csproj`, `*.fsproj` or `*.sln`. Elixir: `mix.exs` (enforced by `src/main/project/__tests__/detectProjectTypes.test.ts`).
2. A repo matching several rows gets every matching type, and a repo matching none gets no type (enforced by `src/main/project/__tests__/detectProjectTypes.test.ts`).
3. `src/renderer/theme/projectTypeColors.ts` maps every `ProjectType` to its `--color-badge-<type>-fg` and `--color-badge-<type>-bg` tokens as a `Record<ProjectType, …>`, so a new type without colours fails to compile (enforced by `pnpm run typecheck`). Both tokens are declared in both themes (enforced by `test/unit/tokens.contrast.test.ts` and `pnpm run lint:vars`).
4. The filter and the card badges take their colours from that one map (enforced by `src/renderer/theme/projectTypeColors.test.ts`).
5. No file under `src/renderer` holds its own list of project types. `src/renderer/components/TypeFilter.tsx` gets its toggles only from the available-types selector (enforced by `src/renderer/components/TypeFilter.test.tsx`).
6. `src/renderer/selectors/repoList.ts` computes the available-types list from the repos of the last finished scan. The list changes only when a scan ends, never while entries stream in (enforced by `src/renderer/selectors/repoList.test.ts`, and by `e2e/layoutShift.spec.ts` recording the toggle boxes during a scan).
7. Identifiers: a saved type selection that no scanned repo has stays saved and shows as a selected toggle until the user clears it. A scan never drops, re-maps or hides it (enforced by `src/renderer/components/TypeFilter.test.tsx`).
8. Trust: scanned repos are hostile (ADR-0006 clause 1). Detection only compares file names in the repo's top folder, from the scanner's `fs.readdir` results, against the marker table. It never reads a marker file's contents, never follows a symlink and never runs a program.

## Consequences
Easier: adding a type takes one table row, one union member and its tokens, and the compiler points to anything missing. The filter never moves during a scan and never loses a saved choice. Harder: new toggles appear in one step when a scan ends. Because the row wraps, that can add a line and shift the list once, as last-commit sort does under R-22. Each new type also needs token pairs that pass AA in both themes.
