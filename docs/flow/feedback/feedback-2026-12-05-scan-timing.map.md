# Feedback, 2026-12-05

From feedback-2026-12-05-scan-timing.md: each item and what answers it.

| Feedback | Answered by |
|---|---|
| The 3-second listing target in ADR-0005 clause 2 has now been missed: the e2e test "lists 100 repos within 3 seconds" measured 3,057 to 3,330 ms on this machine while other work ran, and 2,808 ms on a rerun. That is the trigger ADR-0005 names, so plan the scanner upgrade: measure where the 100-repo refresh spends its time first, then make the scanner list 100 repos in well under 3 seconds on a loaded machine, without breaking the read-only git rules (ADR-0001) or the skeleton and layout rules. | R-114, R-115, R-116, T-114, T-115 |
| Until the upgrade lands, the e2e timing check fails on a loaded machine and costs a delivery round on nearly every task, though no task touches the scanner. Give the check a margin: it fails above 4 seconds, while 3 seconds stays the target the upgrade aims for and ADR-0005 still triggers on. Record the 4-second check limit and why in a new ADR that amends ADR-0005 clause 2. | R-117, T-113 |
