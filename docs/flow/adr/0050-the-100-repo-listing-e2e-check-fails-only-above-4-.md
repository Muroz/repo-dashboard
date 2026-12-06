# ADR-0050: The 100-repo listing e2e check fails only above 4 seconds and warns between 3 and 4, while 3 seconds stays the ADR-0005 trigger

Date: 2026-12-05
Applies to: e2e/clickAndTimeScan.ts, e2e/readonly-offline.spec.ts

## Status
Accepted

## Relations
- Amends [ADR-0005](0005-scaling-upgrades-are-built-only-when-their-documen.md) clause 2
- Related to [ADR-0051](0051-the-scanner-upgrade-is-measured-first-by-a-committ.md)
- Related to [ADR-0052](0052-the-scanner-upgrade-s-acceptance-target-is-scan-en.md)

## Context
ADR-0005 clause 2 makes a missed 3-second listing target the trigger for the scanner upgrade. The e2e test "lists 100 repos within 3 seconds" measured 3,057 to 3,330 ms on a loaded machine and 2,808 ms on a rerun (feedback 1), so that trigger is now met. Until the upgrade lands, the check fails on nearly every task, though none of them touches the scanner. Each failure costs a delivery round (feedback 2).

R-117 sets a 4-second fail limit both before and after the upgrade. Runs between 3 and 4 seconds must pass with a warning, and 3 seconds stays the target that triggers ADR-0005. The 4-second limit clears the worst loaded run seen (3,330 ms) by about 20%. It still catches a regression that makes listing a third slower than the target.

Without a recorded decision, a contributor could do any of three things:
- tighten the check back to 3 s and bring back the failures;
- loosen it further;
- treat 4 s as the new target, so ADR-0005 would never fire again.

## Decision
1. The e2e test titled "lists 100 repos within 3 seconds" fails only when listing takes more than 4000 ms. This limit holds both before and after the scanner upgrade.
2. The listing target stays 3000 ms. ADR-0005 clause 2's trigger, "the 3-second listing target being missed", is still read against 3000 ms and never against the 4000 ms check limit.
3. A run over 3000 ms and up to 4000 ms passes and prints a warning. The warning gives the measured milliseconds and says that the 3-second target that triggers ADR-0005 clause 2 was missed. A run at or under 3000 ms passes silently.
4. Both values are defined once, as the exported constants `LIST_TARGET_MS = 3000` and `LIST_FAIL_MS = 4000` in `e2e/clickAndTimeScan.ts`. One exported function in that file classifies a measured time as pass, warn or fail. The e2e test uses that function and holds no number of its own (enforced by `test/clickAndTimeScan.test.ts`, with rows at 3000, 3001, 4000 and 4001 ms and a row asserting that the warning text names ADR-0005).
5. Lowering the fail limit back to 3000 ms after the upgrade lands is not part of the upgrade. Changing either constant, or removing the warning, takes a new ADR that amends this one.

## Consequences
Easier: tasks that don't touch the scanner stop failing on load noise, and the warning still shows a slow run. The test keeps its 3-second name, and ADR-0005 keeps a clear trigger.

Harder: a listing time between 3 and 4 seconds no longer blocks a merge, so someone has to read the warnings to notice the target being missed again. The gate does not catch a real regression smaller than the margin.
