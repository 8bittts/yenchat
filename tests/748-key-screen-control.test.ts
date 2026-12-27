import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const cli = resolve(
	import.meta.dir,
	"../scripts/rebuild/134-key-screen-control.ts",
);

function session(hz = 60, delay = 16667, shift = 16, baseMs = 8) {
	const runs = Array.from({ length: 10 }, (_, i) => {
		const delayed = i % 2 === 1;
		const samples = Array.from({ length: 150 }, (_, j) => {
			const posted = 1_000_000_000_000 + i * 1_000_000_000 + j * 4_800_000;
			const ms =
				baseMs + Math.floor(i / 2) + (delayed ? shift : 0) + (j % 2) * 2;
			return { index: j + 1, posted, displayed: posted + ms * 24000 };
		});
		return {
			targetExit: 0,
			observerExit: 0,
			receipt: {
				trialID: i + 1,
				delayMicroseconds: delayed ? delay : 0,
				numer: 125,
				denom: 3,
				samples,
			},
		};
	});
	return { hz, cores: 8, load: 0.5, runs };
}

function check(input: unknown, status: number) {
	const child = spawnSync(process.execPath, [cli], {
		encoding: "utf8",
		input: JSON.stringify(input),
	});
	expect(child.status, child.stderr).toBe(status);
	if (status === 2) {
		expect(child.stdout).toBe("");
		expect(child.stderr).toContain("Invalid");
		return child.stderr;
	}
	return JSON.parse(child.stdout);
}

test("compares ranges of run means using Mach ticks at fixed refresh", () => {
	for (const [hz, delay, shift] of [
		[60, 16667, 16],
		[120, 8333, 8],
	] as const) {
		const result = check(session(hz, delay, shift), 0);
		expect(result).toMatchObject({
			verdict: "slower",
			baselineMs: [9, 13],
			delayedMs: [9 + shift, 13 + shift],
			runsPerSide: 5,
			delayMicroseconds: delay,
		});
		expect(result.shiftFrames).toBeCloseTo(0.96);
	}
});

test("touching, overlapping and faster controls are inconclusive", () => {
	for (const shift of [4, 3, -6])
		expect(check(session(60, 16667, shift, 24), 1).verdict).toBe(
			"inconclusive",
		);
});

test("a separated sub-frame shift reports sensitivity without rounding to a frame", () => {
	expect(check(session(60, 16667, 5, 24), 0).shiftFrames).toBeCloseTo(0.3);
});

function at<T>(values: T[], index: number): T {
	const item = values[index];
	if (item === undefined) throw new Error("missing fixture");
	return item;
}

// The last two clocks place the hold between ticks, on opposite sides of half a tick.
for (const [hz, delay, numer, denom, minimumTicks] of [
	[60, 16667, 125, 3, 400_008],
	[120, 8333, 125, 3, 199_992],
	[60, 16667, 128, 3, 390_633],
	[60, 16667, 256, 5, 325_528],
] as const) {
	test(`checks the shortest allowed response at ${hz} Hz with ${numer}/${denom} ns per tick`, () => {
		const input = session(hz, delay);
		for (const run of input.runs) {
			run.receipt.numer = numer;
			run.receipt.denom = denom;
		}
		const sample = at(at(input.runs, 9).receipt.samples, 149);
		sample.displayed = sample.posted + minimumTicks;
		expect(check(input, 0).verdict).toBe("slower");

		sample.displayed -= 1;
		expect(check(input, 2)).toContain("response shorter than requested delay");
	});
}

test("checks both exact time bounds near the largest safe timestamp", () => {
	const input = session();
	const gap = 1_000_000_060;
	for (const [i, run] of input.runs.entries()) {
		run.receipt.numer = 1_666_699_999;
		run.receipt.denom = 1_666_700_099;
		for (const [j, sample] of run.receipt.samples.entries()) {
			sample.posted = Number.MAX_SAFE_INTEGER - (1500 - 150 * i - j) * gap;
			sample.displayed = sample.posted + (i % 2 ? 1_000_000_059 : 1);
		}
	}
	const last = at(at(input.runs, 9).receipt.samples, 149);
	expect(check(input, 0).verdict).toBe("slower");
	last.displayed += 1;
	expect(check(input, 2)).toContain("response timeout");

	// The scaled lower bound and the preceding tick differ by one, below binary64 precision.
	last.displayed = last.posted + 16_667_002;
	expect(check(input, 0).verdict).toBe("slower");
	last.displayed -= 1;
	expect(check(input, 2)).toContain("response shorter than requested delay");
});

type Session = ReturnType<typeof session>;
function untag(input: Session) {
	for (const run of input.runs) Reflect.deleteProperty(run.receipt, "trialID");
}

test("accepts unique IDs throughout the 24-bit range in capture order", () => {
	const input = session();
	at(input.runs, 1).receipt.trialID = 0xff_ffff;
	expect(check(input, 0).runsPerSide).toBe(5);
});

test("rejects archived receipts even when the rest of the session is valid", () => {
	const input = session();
	untag(input);
	expect(check(input, 2)).toContain("trial ID");
});

test("requires the ID inside every receipt", () => {
	const input = session();
	const run = at(input.runs, 9);
	Object.assign(run, { trialID: run.receipt.trialID });
	Reflect.deleteProperty(run.receipt, "trialID");
	expect(check(input, 2)).toContain("trial ID");
});

test("rejects IDs outside the positive 24-bit integers", () => {
	for (const trialID of [0, -1, 1.5, 0x100_0000, "12", true, null]) {
		const input = session();
		Object.assign(at(input.runs, 5).receipt, { trialID });
		expect(check(input, 2)).toContain("trial ID");
	}
});

test("rejects a reused ID across and within sides even with fresh timestamps", () => {
	for (const index of [1, 8, 9]) {
		const input = session();
		at(input.runs, index).receipt.trialID = at(input.runs, 0).receipt.trialID;
		expect(check(input, 2)).toContain("reused trial ID");
	}
});

test("checks a short untagged response before rejecting the missing ID", () => {
	const input = session();
	untag(input);
	const last = at(at(input.runs, 9).receipt.samples, 149);
	last.displayed = last.posted + 400_007;
	expect(check(input, 2)).toContain("response shorter than requested delay");
});

test("reports a changed clock before interpreting its ticks as a short hold", () => {
	const input = session();
	at(input.runs, 1).receipt.numer = 1;
	expect(check(input, 2)).toContain("changed timebase");
	untag(input);
	expect(check(input, 2)).toContain("changed timebase");
});

const invalid: Record<string, (s: Session) => void> = {
	"missing pair": (s) => {
		s.runs.splice(8);
	},
	"unequal sides": (s) => {
		s.runs.pop();
	},
	"replayed run": (s) => {
		s.runs[2] = at(s.runs, 0);
	},
	"wrong order": (s) => {
		at(s.runs, 1).receipt.delayMicroseconds = 0;
	},
	"failed target": (s) => {
		at(s.runs, 0).targetExit = 1;
	},
	"failed observer": (s) => {
		at(s.runs, 9).observerExit = 1;
	},
	"wrong refresh": (s) => {
		s.hz = 120;
	},
	"invalid load": (s) => {
		s.load = -1;
	},
	"missing cores": (s) => {
		s.cores = 0;
	},
	"invalid timebase": (s) => {
		at(s.runs, 0).receipt.denom = 0;
	},
	"changed clock": (s) => {
		at(s.runs, 1).receipt.numer = 126;
	},
	"missing sample": (s) => {
		at(s.runs, 9).receipt.samples.pop();
	},
	"duplicate index": (s) => {
		at(at(s.runs, 0).receipt.samples, 1).index = 1;
	},
	"reordered samples": (s) => {
		at(s.runs, 0).receipt.samples.reverse();
	},
	"unsafe ticks": (s) => {
		at(at(s.runs, 0).receipt.samples, 0).posted = 2 ** 53;
	},
	"stale display": (s) => {
		const a = at(at(s.runs, 0).receipt.samples, 0);
		a.displayed = a.posted;
	},
	"overlapping keys": (s) => {
		at(at(s.runs, 0).receipt.samples, 1).posted = 1_000_000_000_001;
	},
	timeout: (s) => {
		at(at(s.runs, 9).receipt.samples, 149).displayed += 24_000_000;
	},
};
for (const [name, change] of Object.entries(invalid)) {
	test(`rejects ${name}`, () => {
		const input = session();
		change(input);
		const error = check(input, 2);
		expect(error).not.toContain("trial ID");
		untag(input);
		expect(check(input, 2)).toBe(error);
	});
}
