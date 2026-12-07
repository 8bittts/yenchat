// The write guard of a harness run (`_docs/16-rebuild.md` → Run guards).
// Before the run it snapshots three things by path, size and digest: an
// untouched control copy of the fixture home, a canary folder in each
// location class outside the fixture that a run could reach by mistake, and,
// on a shared Mac, every operator root the isolation record lists, through
// `operator-state.ts` (digests only; no content is kept). After the run any
// difference fails and names the path.

import {
	cpSync,
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import {
	diffSnapshots,
	OPERATOR_ROOTS,
	type Snapshot,
	snapshotOperatorState,
} from "./operator-state";

const RECORD = "rebuild/isolation/state-isolation.json";

/**
 * The location classes outside the fixture and outside the operator's home
 * where a mis-isolated run could write, each with the state class of the
 * isolation record that names it. Operator-home classes are hashed instead of
 * canaried, because placing a file there is itself a write to the operator's
 * state.
 */
export const CANARY_CLASSES = {
	"fixed-paths":
		"the fixture's parent folder, the fixed /tmp of ISO-class.fixed-tmp",
	"temporary-files":
		"the per-user temporary folder, which neither CFFIXED_USER_HOME nor TMPDIR moves for Foundation",
} as const;
export type CanaryClass = keyof typeof CANARY_CLASSES;

export function defaultCanaryDirs(
	fixtureHome: string,
): Record<CanaryClass, string> {
	return {
		"fixed-paths": dirname(fixtureHome),
		"temporary-files": tmpdir(),
	};
}

interface IsolationRecord {
	operator_roots?: string[];
	plan_classes?: Record<string, string[]>;
	unsafe_classes?: Record<string, string[]>;
}

function readRecord(root: string): IsolationRecord {
	return JSON.parse(
		readFileSync(join(root, RECORD), "utf8"),
	) as IsolationRecord;
}

/** The operator roots of the record; each must be one `operator-state.ts` hashes. */
export function recordOperatorRoots(root: string): string[] {
	const roots = readRecord(root).operator_roots ?? [];
	if (roots.length === 0) throw new Error(`${RECORD} lists no operator roots`);
	const unknown = roots.filter((r) => !OPERATOR_ROOTS.includes(r));
	if (unknown.length > 0)
		throw new Error(
			`operator roots not in OPERATOR_ROOTS: ${unknown.join(", ")}`,
		);
	return roots;
}

/** Each canary class must be a state class the isolation record names. */
export function recordCanaryClasses(root: string): CanaryClass[] {
	const record = readRecord(root);
	const named = new Set([
		...Object.keys(record.plan_classes ?? {}),
		...Object.values(record.unsafe_classes ?? {}).flat(),
	]);
	const classes = Object.keys(CANARY_CLASSES) as CanaryClass[];
	const missing = classes.filter((c) => !named.has(c));
	if (missing.length > 0)
		throw new Error(`${RECORD} names no state class ${missing.join(", ")}`);
	return classes;
}

type Entries = [string, string][];

export interface Watched {
	label: string;
	path: string;
	entries: Entries;
}

export interface WriteState {
	token: string;
	controls: Watched[];
	canaries: Watched[];
	operator: { home: string; roots: string[]; entries: Entries } | null;
}

/** Path, size and digest of every entry under a folder, keyed relative to its parent. */
export function snapshotDir(dir: string): Snapshot {
	return snapshotOperatorState(dirname(dir), [basename(dir)]);
}

function watch(label: string, path: string): Watched {
	return { label, path, entries: [...snapshotDir(path)] };
}

export interface FixturePair {
	home: string;
	/** The untouched second copy; it must not exist yet. */
	control: string;
}

export interface WriteOptions {
	fixtures: FixturePair[];
	token: string;
	canaryDirs: Record<CanaryClass, string>;
	/** The operator's home on a shared Mac; null on a guest or second user. */
	operatorHome: string | null;
	operatorRoots: string[];
}

function copyControl(pair: FixturePair): Watched {
	if (!existsSync(pair.home))
		throw new Error(`fixture home ${pair.home} does not exist`);
	if (existsSync(pair.control))
		throw new Error(`control copy ${pair.control} already exists`);
	cpSync(pair.home, pair.control, { recursive: true, verbatimSymlinks: true });
	return watch("control", pair.control);
}

/** Copy each fixture to its control, place the canaries and take every snapshot. */
export function beforeWrites(options: WriteOptions): WriteState {
	if (options.fixtures.length === 0) throw new Error("no fixture to control");
	const controls = options.fixtures.map(copyControl);
	const canaries: Watched[] = [];
	for (const [label, parent] of Object.entries(options.canaryDirs)) {
		const dir = join(
			realpathSync(parent),
			`yen-run-guard-canary-${options.token}`,
		);
		mkdirSync(dir);
		writeFileSync(join(dir, "canary"), `${label} ${options.token}\n`);
		canaries.push(watch(label, dir));
	}
	if (canaries.length === 0) throw new Error("no canary was placed");
	const operator =
		options.operatorHome === null
			? null
			: {
					home: options.operatorHome,
					roots: options.operatorRoots,
					entries: [
						...snapshotOperatorState(
							options.operatorHome,
							options.operatorRoots,
						),
					],
				};
	if (operator && operator.entries.length === 0)
		throw new Error("the operator snapshot is empty");
	return { token: options.token, controls, canaries, operator };
}

function changedUnder(watched: Watched): string[] {
	const now = existsSync(watched.path)
		? snapshotDir(watched.path)
		: new Map([[basename(watched.path), "absent"]]);
	return diffSnapshots(new Map(watched.entries), now).map((rel) =>
		join(dirname(watched.path), rel),
	);
}

export interface WriteReport {
	problems: string[];
	control_entries: number;
	canary_entries: number;
	operator_entries: number;
}

/** Compare every snapshot of `before` with now; each difference names its path. */
export function afterWrites(state: WriteState): WriteReport {
	const problems: string[] = [];
	for (const control of state.controls)
		for (const path of changedUnder(control))
			problems.push(`control fixture changed: ${path}`);
	for (const canary of state.canaries)
		for (const path of changedUnder(canary))
			problems.push(`canary (${canary.label}) changed: ${path}`);
	if (state.operator) {
		const now = snapshotOperatorState(
			state.operator.home,
			state.operator.roots,
		);
		for (const rel of diffSnapshots(new Map(state.operator.entries), now))
			problems.push(`operator root changed: $HOME/${rel}`);
	}
	return {
		problems,
		control_entries: state.controls.reduce((n, c) => n + c.entries.length, 0),
		canary_entries: state.canaries.reduce((n, c) => n + c.entries.length, 0),
		operator_entries: state.operator?.entries.length ?? 0,
	};
}

/** Remove the control copies and canaries this guard created. */
export function removeWatched(state: WriteState): void {
	for (const watched of [...state.controls, ...state.canaries])
		rmSync(watched.path, { recursive: true, force: true });
}

/**
 * Hash the operator roots twice, `seconds` apart, and return the roots that
 * changed. A run starts only after a quiet window, so a later difference is
 * less likely to be the live app's own write.
 */
export function quietWindow(
	home: string,
	roots: string[],
	seconds: number,
): string[] {
	const first = snapshotOperatorState(home, roots);
	Bun.sleepSync(seconds * 1000);
	const changed = diffSnapshots(first, snapshotOperatorState(home, roots));
	return roots.filter((root) =>
		changed.some((path) => path === root || path.startsWith(`${root}/`)),
	);
}
