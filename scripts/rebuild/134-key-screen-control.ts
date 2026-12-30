// bun scripts/rebuild/134-key-screen-control.ts < session.json
// Supply {hz, cores, load, runs: [{targetExit, observerExit, receipt}, ...]}.
// Embed each unmodified screen JSON in capture order. Keep stderr logs separately.
// Exit 0 detects a slower control, 1 is inconclusive, 2 rejects invalid evidence.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

function record(value: unknown): asserts value is Record<string, unknown> {
	assert(
		value && typeof value === "object" && !Array.isArray(value),
		"expected JSON object",
	);
}

function positive(value: unknown, name: string, max = Number.MAX_SAFE_INTEGER) {
	assert(
		typeof value === "number" &&
			Number.isSafeInteger(value) &&
			value > 0 &&
			value <= max,
		name,
	);
	return value;
}

export function measure(
	receipt: unknown,
	delay: number,
	previous: { last: number; numer: number; denom: number } | undefined,
	count = 150,
) {
	record(receipt);
	assert(receipt.delayMicroseconds === delay, "unexpected marker delay");
	const numer = positive(receipt.numer, "numer", 0xffffffff);
	const denom = positive(receipt.denom, "denom", 0xffffffff);
	if (previous)
		assert(
			numer === previous.numer && denom === previous.denom,
			"changed timebase",
		);
	const samples = receipt.samples;
	assert(
		Array.isArray(samples) && samples.length === count,
		`expected ${count} responses`,
	);
	const minimum = BigInt(delay) * 1_000n * BigInt(denom);
	const maximum = 1_000_000_000n * BigInt(denom);
	let last = previous?.last ?? 0;
	let ticks = 0n;
	for (const [i, sample] of samples.entries()) {
		record(sample);
		assert(sample.index === i + 1, "nonconsecutive response");
		const posted = positive(sample.posted, "posted");
		const displayed = positive(sample.displayed, "displayed");
		assert(posted > last && displayed > posted, "out-of-order timestamps");
		const elapsed = BigInt(displayed - posted);
		const scaled = elapsed * BigInt(numer);
		assert(scaled >= minimum, "response shorter than requested delay");
		assert(scaled <= maximum, "response timeout");
		ticks += elapsed;
		last = displayed;
	}
	return {
		last,
		trialID: receipt.trialID,
		numer,
		denom,
		mean: Number(ticks * BigInt(numer)) / (denom * count * 1e6),
	};
}

function summarize(values: number[]) {
	let low = Infinity;
	let high = -Infinity;
	let sum = 0;
	for (const value of values) {
		low = Math.min(low, value);
		high = Math.max(high, value);
		sum += value;
	}
	return { low, high, mean: sum / values.length };
}

function compare(input: unknown) {
	record(input);
	const { hz, load, runs } = input;
	const cores = positive(input.cores, "core count");
	assert(
		typeof hz === "number" && Number.isFinite(hz) && hz > 0,
		"fixed refresh rate",
	);
	const delayMicroseconds = positive(
		Math.round(1e6 / hz),
		"one-frame delay",
		65535,
	);
	assert(
		typeof load === "number" && Number.isFinite(load) && load >= 0,
		"host load",
	);
	assert(
		Array.isArray(runs) && runs.length >= 10 && runs.length % 2 === 0,
		"expected at least five pairs",
	);
	const baseline: number[] = [];
	const delayed: number[] = [];
	const trialIDs: unknown[] = [];
	let previous: ReturnType<typeof measure> | undefined;
	for (const [i, run] of runs.entries()) {
		record(run);
		assert(
			run.targetExit === 0 && run.observerExit === 0,
			"both processes must exit zero",
		);
		const result = measure(
			run.receipt,
			i % 2 ? delayMicroseconds : 0,
			previous,
		);
		(i % 2 ? delayed : baseline).push(result.mean);
		trialIDs.push(result.trialID);
		previous = result;
	}
	// Keep the original failure reason for malformed archived runs.
	const ids = new Set(
		trialIDs.map((id) => positive(id, "trial ID", 0xff_ffff)),
	);
	assert(ids.size === runs.length, "reused trial ID");
	const a = summarize(baseline);
	const b = summarize(delayed);
	return {
		verdict: b.low > a.high ? "slower" : "inconclusive",
		hz,
		cores,
		load,
		delayMicroseconds,
		runsPerSide: baseline.length,
		baselineMs: [a.low, a.high],
		delayedMs: [b.low, b.high],
		shiftFrames: ((b.mean - a.mean) * hz) / 1000,
	};
}

if (import.meta.main) {
	try {
		const result = compare(JSON.parse(readFileSync(0, "utf8")));
		console.log(JSON.stringify(result));
		process.exitCode = result.verdict === "slower" ? 0 : 1;
	} catch (error) {
		console.error(
			"Invalid key-to-screen session",
			error instanceof assert.AssertionError ? error.message : "expected JSON",
		);
		process.exitCode = 2;
	}
}
