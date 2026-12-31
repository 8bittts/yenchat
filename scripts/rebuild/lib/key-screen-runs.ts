// The order, the trial IDs, the pane's program and the judges of the
// key-to-screen runs (`146-key-screen.ts`). `_docs/09-quality.md` → Key to
// screen says what a valid run is.

import {
	existsSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { measure } from "../134-key-screen-control";
import { REPO_ROOT, run } from "./host";
import { rotation } from "./measure";

/** The keys of a run, which `134-key-screen-control.ts` requires. */
export const KEYS = 150;

export interface KeyRun {
	round: number;
	/** Its place among the sides; 0 also runs with the delay. */
	side: number;
	delayed: boolean;
}

/**
 * Every side once a round, each first in turn. The delayed run of the first
 * side follows its own run at once, so the two alternate over the session.
 */
export function order(rounds: number, sides: number): KeyRun[] {
	return Array.from({ length: rounds }, (_, round) =>
		rotation(sides, round).flatMap((side) =>
			(side === 0 ? [false, true] : [false]).map((delayed) => ({
				round,
				side,
				delayed,
			})),
		),
	).flat();
}

const SHORT_TRIAL = 10;

export interface KeyTrial extends KeyRun {
	keys: number;
	reported: boolean;
}

/** Decide which windows count before reserving their IDs or reading any timing. */
export function keyTrials(
	rounds: number,
	sides: number,
	smoke: boolean,
): KeyTrial[] {
	const runs = order(rounds, sides).map((run) => ({
		...run,
		keys: smoke ? SHORT_TRIAL : KEYS,
		reported: true,
	}));
	if (smoke) return runs;
	const warmup = order(1, sides).map((run) => ({
		...run,
		round: -1,
		keys: SHORT_TRIAL,
		reported: false,
	}));
	return [...warmup, ...runs];
}

/** Allow ten minutes to find 30 quiet seconds after the first launches. */
export async function settleKeys(
	maxBusy: number,
	sample: () => Promise<number>,
) {
	const limit = Math.min(1, maxBusy);
	let quiet = 0;
	for (let count = 1; count <= 120; count++) {
		const busy = await sample();
		if (!Number.isFinite(busy) || busy < 0)
			throw new Error("invalid background load after key warmup");
		quiet = busy <= limit ? quiet + 1 : 0;
		if (quiet === 6) return count;
	}
	throw new Error(
		`after key warmup the Mac did not stay at or below ${limit} busy cores for 30 seconds`,
	);
}

const SERIALS = 4096;

// Reserve the next file before reading the counter. Its rename publishes the
// new counter and releases the reservation in a single operation.
function reserve(path: string) {
	for (let tries = 0; tries < 200; tries++) {
		try {
			writeFileSync(path, "", { flag: "wx" });
			return;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
			Bun.sleepSync(5);
		}
	}
	throw new Error("Another reservation of trial IDs is unfinished");
}

function advance(ledger: string, count: number) {
	const pending = `${ledger}.part`;
	reserve(pending);
	try {
		const text = existsSync(ledger) ? readFileSync(ledger, "utf8").trim() : "0";
		if (!/^\d+$/.test(text))
			throw new Error(`the record of the trial IDs holds "${text}"`);
		const next = Number(text);
		if (next + count > SERIALS)
			throw new Error(`only ${SERIALS} trial IDs exist, and ${next} are used`);
		writeFileSync(pending, `${next + count}\n`);
		renameSync(pending, ledger);
		return next;
	} catch (error) {
		unlinkSync(pending);
		throw error;
	}
}

/**
 * New trial IDs. The ledger holds the next serial number, so no later session
 * gets an ID again; each ID has 12 bits set, so all markers have one length.
 */
export function trialIds(ledger: string, count: number): number[] {
	if (!Number.isSafeInteger(count) || count < 1)
		throw new Error("expected a positive trial count");
	const next = advance(ledger, count);
	return Array.from({ length: count }, (_, i) => {
		const serial = next + i;
		return (serial << 12) | (SERIALS - 1 - serial);
	});
}

function completionFile(out: string, trial: number): string {
	return join(out, `observed-${trial}`);
}

/** The pane must stay open after the target has restored the terminal. */
export function targetScript(
	tool: string,
	out: string,
	delay: number,
	trial: number,
	keys = KEYS,
): string {
	for (const path of [tool, out])
		if (path.includes("'")) throw new Error(`${path} holds a quote`);
	return [
		`YEN_MARKER_COUNT=${keys} YEN_MARKER_DONE='${completionFile(out, trial)}' '${tool}' target ${delay} ${trial}`,
		`echo $? > '${join(out, "target-exit")}'`,
		"exec /bin/sleep 120",
		"",
	].join("\n");
}

/** One font size, opaque cells and no blinking cursor, which would draw frames of its own. */
export const keyConfig = (script: string): string =>
	[
		"font-size = 13",
		"background-opacity = 1",
		"cursor-style-blink = false",
		`command = direct:/bin/bash ${script}`,
		"",
	].join("\n");

export interface ScreenReceipt {
	trialID: number;
	delayMicroseconds: number;
	numer: number;
	denom: number;
	samples: { index: number; posted: number; displayed: number }[];
}

type KeyPlan = { trial: number; keys: number; delay: number };

function checkReceipt(receipt: ScreenReceipt, plan: KeyPlan): void {
	if (receipt.trialID !== plan.trial) throw new Error("unexpected trial ID");
	if (receipt.samples.length === 0) throw new Error("no answer to a key");
	measure(receipt, plan.delay, undefined, plan.keys);
}

export function confirmObserver(
	out: string,
	receipt: ScreenReceipt,
	plan: KeyPlan,
): void {
	checkReceipt(receipt, plan);
	writeFileSync(completionFile(out, plan.trial), "", { flag: "wx" });
}

export function keyValuesOf(
	receipt: ScreenReceipt,
	plan: KeyPlan,
	targetExit: string,
): Record<string, number> {
	if (targetExit.trim() !== "0")
		throw new Error("the key target must exit zero");
	checkReceipt(receipt, plan);
	const { numer, denom, samples } = receipt;
	const times = samples
		.map((s) => ((s.displayed - s.posted) * numer) / denom / 1e6)
		.sort((a, b) => a - b);
	return {
		"key-to-screen-ms": times.reduce((sum, t) => sum + t, 0) / times.length,
		"key-to-screen-p90-ms": times[Math.floor(times.length * 0.9)] as number,
	};
}

export interface ControlRun {
	targetExit: number;
	observerExit: number;
	receipt: ScreenReceipt;
}

/** Whether one frame of delay measured slower. Invalid evidence is an error, not an answer. */
export function controlOf(
	mac: { hz: number; cores: number; load: number },
	runs: ControlRun[],
): { held: boolean; answer: Record<string, unknown> } {
	const judged = run(
		process.execPath,
		[join(REPO_ROOT, "scripts/rebuild/134-key-screen-control.ts")],
		{ input: JSON.stringify({ ...mac, runs }) },
	);
	if (judged.status !== 0 && judged.status !== 1)
		throw new Error(judged.stderr.trim() || "the delay control gave no answer");
	return { held: judged.status === 0, answer: JSON.parse(judged.stdout) };
}

/** What the person must allow before a run, from the tool's `access` line. */
export function accessProblems(text: string): string[] {
	const found = /^screen=(true|false) post=(true|false)$/m.exec(text);
	if (!found) throw new Error("the key tool did not name its permissions");
	const allow = (part: string) =>
		`allow this terminal in System Settings, Privacy & Security, ${part}`;
	return [
		found[1] === "true" ? "" : allow("Screen & System Audio Recording"),
		found[2] === "true" ? "" : allow("Accessibility"),
	].filter(Boolean);
}
