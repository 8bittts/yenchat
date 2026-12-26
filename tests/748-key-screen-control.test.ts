import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

const cli = resolve(
	import.meta.dir,
	"../scripts/rebuild/134-key-screen-control.ts",
);

function session(hz = 60, delay = 16667, shift = 16) {
	const runs = Array.from({ length: 10 }, (_, i) => {
		const delayed = i % 2 === 1;
		const samples = Array.from({ length: 150 }, (_, j) => {
			const posted = 1_000_000_000_000 + i * 1_000_000_000 + j * 4_800_000;
			const ms = 8 + Math.floor(i / 2) + (delayed ? shift : 0) + (j % 2) * 2;
			return { index: j + 1, posted, displayed: posted + ms * 24000 };
		});
		return {
			targetExit: 0,
			observerExit: 0,
			receipt: {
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
		return;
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
		expect(check(session(60, 16667, shift), 1).verdict).toBe("inconclusive");
});

test("a separated sub-frame shift reports sensitivity without rounding to a frame", () => {
	expect(check(session(60, 16667, 5), 0).shiftFrames).toBeCloseTo(0.3);
});

function at<T>(values: T[], index: number): T {
	const item = values[index];
	if (item === undefined) throw new Error("missing fixture");
	return item;
}

type Session = ReturnType<typeof session>;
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
		at(s.runs, 1).receipt.numer = 1;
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
		check(input, 2);
	});
}
