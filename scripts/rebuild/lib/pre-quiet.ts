// The quiet window covers only its own seconds, so a change between a
// capture's before snapshot and the window's start (the operator's own YEN
// writing a timer value while the copy is prepared) would read as the run's
// difference. The capture refuses there instead, before anything launches.
import {
	diffSnapshots,
	type Snapshot,
	snapshotOperatorState,
} from "./operator-state";

export function requireUnchangedSince(
	before: Snapshot,
	now: () => Snapshot = () => snapshotOperatorState(),
): void {
	const changed = diffSnapshots(before, now());
	if (changed.length > 0)
		throw new Error(
			`QUIET-REFUSAL: operator roots changed while the copy was prepared, before the quiet window: ${changed.join(", ")}; nothing launched`,
		);
}
