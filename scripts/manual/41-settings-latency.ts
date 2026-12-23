// bun scripts/manual/41-settings-latency.ts < runs.jsonl
// Keep every attempt in launch order. A failed attempt invalidates the session.
// See 41-capture-settings.swift for the capture protocol.
import { median } from "../rebuild/lib/measure";

interface Observation {
	title: string;
	selected: string;
	enabled: boolean;
	contrast: number;
	baseline: number;
	frames: [number, number][];
}
interface Run {
	pid: number;
	launch: number;
	version: string;
	region: string;
	cores: number;
	load: string;
	open: Observation;
	reopen: Observation;
	switchPane: Observation;
}

function valid(value: number, max: number) {
	return Number.isFinite(value) && value >= 0 && value <= max;
}

// Residuals are mean absolute channel differences from the settled inspector.
// Allow two levels of capture noise, but require a clearly different starting image.
export function latency(o: Observation, pane: string) {
	if (o.title !== pane || o.selected !== pane || o.enabled !== true)
		throw Error("Wrong or disabled pane");
	if (
		!valid(o.contrast, 255) ||
		o.contrast < 32 ||
		!valid(o.baseline, 255) ||
		o.baseline < 5
	)
		throw Error("Blank or unchanged inspector");
	let first = 0;
	let previous = 0;
	for (const [ms, residual] of o.frames) {
		if (!valid(ms, 3000) || ms <= previous || !valid(residual, 255))
			throw Error("Invalid display samples");
		previous = ms;
		first = residual > 2 ? 0 : first || ms;
	}
	if (!first || first > 2000) throw Error("Usable frame timeout");
	return first;
}

function stats(values: number[]) {
	return {
		median: median(values),
		min: Math.min(...values),
		max: Math.max(...values),
	};
}

function summary(values: number[]) {
	const before = stats(values.filter((_, i) => i % 2 === 0));
	const after = stats(values.filter((_, i) => i % 2 === 1));
	const deltaMs = after.median - before.median;
	const overlap = before.min <= after.max && after.min <= before.max;
	const noise = Math.max(before.max - before.min, after.max - after.min);
	return {
		before,
		after,
		deltaMs,
		signal:
			overlap || Math.abs(deltaMs) <= noise
				? "within noise"
				: "outside observed range of variation",
		values,
	};
}

function host(row: Run, cores: number | undefined) {
	if (
		!Number.isInteger(row.cores) ||
		row.cores <= 0 ||
		row.cores !== cores ||
		!row.load?.trim()
	)
		throw Error("Missing or inconsistent host evidence");
}
function validate(rows: Run[]) {
	if (rows.length < 10 || rows.length % 2)
		throw Error("Need at least five complete alternating pairs");
	let previous = 0;
	for (const [i, row] of rows.entries()) {
		if ("error" in row || row.version !== (i % 2 ? "2.000" : "1.313"))
			throw Error(`Failed or out of order run ${i + 1}`);
		if (
			!Number.isInteger(row.pid) ||
			row.pid <= 0 ||
			!Number.isFinite(row.launch) ||
			row.launch <= previous
		)
			throw Error("Need distinct fresh launches in order");
		previous = row.launch;
		host(row, rows[0]?.cores);
		if (!row.region || row.region !== rows[i % 2]?.region)
			throw Error("Inspector region drift");
	}
}

export function compare(rows: Run[]) {
	validate(rows);
	return {
		verdict: "inconclusive",
		limiter:
			"Supply separate untimed profile evidence and confirm quiet host, matched release settings and capture regions before drawing conclusions.",
		unit: "ms",
		before: "1.313",
		after: "2.000",
		runsPerSide: rows.length / 2,
		failures: 0,
		retries: 0,
		timeouts: 0,
		cores: rows[0]?.cores,
		loads: rows.map((row) => row.load),
		open: summary(rows.map((row) => latency(row.open, "Appearance"))),
		reopen: summary(rows.map((row) => latency(row.reopen, "Appearance"))),
		switchPane: summary(rows.map((row) => latency(row.switchPane, "General"))),
	};
}

function failure(row: Run & { error?: string }) {
	if ("error" in row) return String(row.error);
	try {
		latency(row.open, "Appearance");
		latency(row.reopen, "Appearance");
		latency(row.switchPane, "General");
		return null;
	} catch (error) {
		return String(error);
	}
}

if (import.meta.main) {
	const lines = (await Bun.stdin.text()).trim().split("\n");
	const attempts = lines.map((line) => JSON.parse(line));
	const failures = attempts.map(failure).filter((reason) => reason !== null);
	if (failures.length) {
		console.error(
			JSON.stringify({
				attempts: attempts.length,
				failures: failures.length,
				retries: 0,
				timeouts: failures.filter((reason) => reason.includes("timeout"))
					.length,
				reasons: failures,
			}),
		);
		process.exit(1);
	}
	console.log(JSON.stringify(compare(attempts), null, 2));
}
