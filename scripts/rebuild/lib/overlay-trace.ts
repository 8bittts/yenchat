// Parse the trace that trace-overlays.sh writes and answer, for every file of
// the generated tree, which upstream file it came from and which pipeline
// steps changed it (`_docs/16-rebuild.md` -> Source inventory).

import { readFileSync } from "node:fs";

export interface TraceStep {
	n: number;
	source: string;
	line: number;
	command: string;
}

export interface TraceEvent {
	kind: "ADD" | "DEL" | "MOD";
	step: number;
	path: string;
	before: string | null;
	after: string | null;
}

export interface Trace {
	steps: Map<number, TraceStep>;
	events: TraceEvent[];
}

export interface FileHistory {
	/** Path of the upstream file this one descends from, or null when the pipeline created it. */
	upstream: string | null;
	/** Steps that changed it or an ancestor under an earlier name, in order. */
	steps: number[];
}

function parseStep(f: string[]): TraceStep {
	return {
		n: Number(f[1]),
		source: f[2] ?? "",
		line: Number(f[3]),
		command: f.slice(4).join(" "),
	};
}

function parseEvent(f: string[]): TraceEvent {
	return {
		kind: f[0] as TraceEvent["kind"],
		step: Number(f[1]),
		path: f[2] ?? "",
		before: f[3] === "-" ? null : (f[3] ?? null),
		after: f[4] === "-" ? null : (f[4] ?? null),
	};
}

const EVENT_KINDS = new Set(["ADD", "DEL", "MOD"]);

export function parseTrace(path: string): Trace {
	const steps = new Map<number, TraceStep>();
	const events: TraceEvent[] = [];
	let end: number | null = null;
	const lines = readFileSync(path, "utf8").split("\n");
	for (const f of lines.filter((l) => l.length > 0).map((l) => l.split("\t"))) {
		if (f[0] === "STEP") steps.set(Number(f[1]), parseStep(f));
		else if (EVENT_KINDS.has(f[0] ?? "")) events.push(parseEvent(f));
		else if (f[0] === "END") end = Number(f[1]);
	}
	if (end !== steps.size - 1) {
		throw new Error(
			"trace has no matching END line: the replay did not finish",
		);
	}
	return { steps, events };
}

function basename(path: string): string {
	return path.slice(path.lastIndexOf("/") + 1);
}

/** A file added in the same step as an identical file was deleted is a rename. */
function matchRename(
	added: TraceEvent,
	deleted: TraceEvent[],
): TraceEvent | undefined {
	const same = deleted.filter((d) => d.before === added.after);
	return same.find((d) => basename(d.path) === basename(added.path)) ?? same[0];
}

/**
 * Follow every upstream file through renames and record each step that
 * touched it. Returns the history of each final path and of each upstream
 * file the pipeline deleted (keyed by its last name).
 */
export function fileHistories(
	trace: Trace,
	upstreamPaths: string[],
): { present: Map<string, FileHistory>; removed: Map<string, FileHistory> } {
	const present = new Map<string, FileHistory>();
	for (const path of upstreamPaths)
		present.set(path, { upstream: path, steps: [] });
	const removed = new Map<string, FileHistory>();
	const byStep = new Map<number, TraceEvent[]>();
	for (const event of trace.events) {
		const list = byStep.get(event.step) ?? [];
		list.push(event);
		byStep.set(event.step, list);
	}
	for (const step of [...byStep.keys()].sort((a, b) => a - b)) {
		applyStep(step, byStep.get(step) ?? [], present, removed);
	}
	return { present, removed };
}

function applyStep(
	step: number,
	events: TraceEvent[],
	present: Map<string, FileHistory>,
	removed: Map<string, FileHistory>,
): void {
	const deleted = events.filter((e) => e.kind === "DEL");
	const claimed = new Set<TraceEvent>();
	for (const event of events.filter((e) => e.kind === "ADD")) {
		const open = deleted.filter((d) => !claimed.has(d));
		const source =
			open.find((d) => d.path === event.path) ?? matchRename(event, open);
		if (source) {
			claimed.add(source);
			const history = present.get(source.path) ?? { upstream: null, steps: [] };
			present.set(event.path, {
				upstream: history.upstream,
				steps: [...history.steps, step],
			});
		} else {
			present.set(event.path, { upstream: null, steps: [step] });
		}
	}
	for (const event of deleted) {
		const history = present.get(event.path);
		if (!claimed.has(event) && history) {
			removed.set(event.path, {
				upstream: history.upstream,
				steps: [...history.steps, step],
			});
		}
		if (!events.some((e) => e.kind === "ADD" && e.path === event.path))
			present.delete(event.path);
	}
	for (const event of events.filter((e) => e.kind === "MOD")) {
		const history = present.get(event.path);
		if (!history)
			throw new Error(`trace modifies ${event.path} before it exists`);
		history.steps.push(step);
	}
}
