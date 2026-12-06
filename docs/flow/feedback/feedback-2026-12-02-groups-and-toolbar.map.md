# Feedback, 2026-12-02

From feedback-2026-12-02-groups-and-toolbar.md: each item and what answers it.

| Feedback | Answered by |
|---|---|
| Settings gives no hint of what Fetch on refresh needs. Under the Fetch on refresh setting, add a short hint that the fetch uses your own git credentials without prompting, with a link that opens the README's "Set up git access before Fetch on refresh" section. | R-73, T-058, T-059, T-060 |
| A card's fetch error should link to the same help, so the user can go from the error to the fix. | R-74, R-72, T-059, T-061 |
| Let the user group repos into named groups, such as "Work" or "Side projects", for ease of visibility. A repo belongs to at most one group. The list shows each group as a section that can be collapsed, with ungrouped repos in their own section. The user can create, rename and delete a group and move a repo into or out of one. Groups are saved with the other settings and survive a rescan. | R-75, R-76, R-77, R-34, T-062, T-063, T-064, T-065, T-066 |
| The project-type filter toggles sit in the toolbar beside the other controls. They won't scale there as more types are added. Move them to their own row under the search bar, wrapping onto more lines when they don't fit. | R-78, T-069 |
| The project-type filter shows a fixed list of four types (Node, Rust, Python and Go). It should list only the types found in the scanned repos, and grow as more are detected. Detect more types from their usual marker files, such as Swift, Java or Kotlin, Ruby, PHP, .NET and Elixir, each with its own badge colour from the design tokens. | R-12, R-40, T-067, T-068 |
| In the toolbar, the "Sort" label sits too close to its dropdown. Increase the space between them, using a spacing token. | R-79, T-070 |
| Each card should link to the repo on its host. Turn the remote URL, SSH or HTTPS, into the repo's web page and open it in the user's browser. Show no link when the repo has no remote or its host isn't known. | R-80, T-071, T-072, T-073, T-074 |
| Bring out each repo's open issues and pull requests: a count of each, each linking to that list on the host. This contacts the host, so it sits behind its own setting, off by default (ADR-0002), and uses the user's own credentials without prompting, as Fetch on refresh does. When the setting is off, the host is unknown or the call fails, the card shows no counts and the rest of the card still works. | R-81, R-82, T-071, T-075, T-076, T-077, T-078, T-079 |
