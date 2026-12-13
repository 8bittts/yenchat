// A timed wait of the runtime capture harness that reports its label, its
// limit and how long it took (`_docs/16-rebuild.md` → Captures), so a run on a
// loaded Mac shows which wait came near or passed its limit.

export interface TimedWait {
	met: boolean;
	elapsedMs: number;
	line: string;
}

/** Poll `check` until it holds or `limitMs` passes, then check once more. */
export function timedWait(
	label: string,
	check: () => boolean,
	limitMs: number,
	pause: () => void,
	now: () => number = Date.now,
): TimedWait {
	const start = now();
	const end = start + limitMs;
	let met = false;
	while (now() < end) {
		if (check()) {
			met = true;
			break;
		}
		pause();
	}
	if (!met) met = check();
	const elapsedMs = now() - start;
	return {
		met,
		elapsedMs,
		line: `RAN|runtime-wait|label=${label} limit_ms=${limitMs} elapsed_ms=${elapsedMs} met=${met}`,
	};
}
