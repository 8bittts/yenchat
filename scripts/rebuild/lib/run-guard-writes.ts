// The write guard of a harness run (`_docs/16-rebuild.md` → Run guards).
// Before the run it snapshots three things by path, size and digest: an
// untouched control copy of the fixture home, a canary folder in each
// location class outside the fixture that a run could reach by mistake, and,
// on a shared Mac, every operator root the isolation record lists, through
// `operator-state.ts` (digests only; no content is kept). It also lists, by
// name, type and size only, the paths outside the home that the isolation
// record names for those classes (the fixed LSP socket folder and the
// clipboard-image folder), which the operator's own YEN may use. After the
// run any difference fails and names the path. The guard removes and writes
// only folders it can prove are its own.

import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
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
const ROWS = "rebuild/rows/state-isolation.jsonl";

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

export interface IsolationRecord {
	hash_skipped?: { row: string; what: string }[];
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

/**
 * How the record writes the folder each class path starts in. Only a path
 * that starts with one of these is a file path the guard can list.
 */
const CLASS_PREFIX: Record<CanaryClass, string> = {
	"fixed-paths": "/tmp/",
	"temporary-files": "<per-user temporary folder>/",
};

/** A path outside the home that the isolation record names for a canary class. */
export interface ClassPath {
	row: string;
	class: CanaryClass;
	path: string;
}

function isCanaryClass(name: string | undefined): name is CanaryClass {
	return name !== undefined && name in CANARY_CLASSES;
}

function placeClassPath(
	entry: { row: string; what: string },
	cls: CanaryClass,
	dirs: Record<CanaryClass, string>,
	uid: number,
): ClassPath {
	const prefix = CLASS_PREFIX[cls];
	if (!entry.what.startsWith(prefix))
		throw new Error(
			`${entry.row} names ${entry.what}, which does not start with ${prefix}`,
		);
	const rest = entry.what.slice(prefix.length).replaceAll("<uid>", String(uid));
	if (/[<>*]/.test(rest))
		throw new Error(`${entry.row} names ${entry.what}, which has a pattern`);
	return { row: entry.row, class: cls, path: join(dirs[cls], rest) };
}

/**
 * The class paths of a record, placed in `dirs`: each `hash_skipped` entry of
 * a row whose class is a canary class. Throws when a class has none or when
 * an entry is not a path the guard can place.
 */
export function classPathsFrom(
	record: IsolationRecord,
	classes: Map<string, string>,
	dirs: Record<CanaryClass, string>,
	uid: number,
): ClassPath[] {
	const found: ClassPath[] = [];
	for (const entry of record.hash_skipped ?? []) {
		const cls = classes.get(entry.row);
		if (isCanaryClass(cls)) found.push(placeClassPath(entry, cls, dirs, uid));
	}
	const order = Object.keys(CANARY_CLASSES);
	for (const cls of order)
		if (!found.some((c) => c.class === cls))
			throw new Error(`the isolation record names no path for class ${cls}`);
	return found.sort(
		(a, b) =>
			order.indexOf(a.class) - order.indexOf(b.class) ||
			a.path.localeCompare(b.path),
	);
}

/** The class paths of the committed record, placed in `dirs`. */
export function recordClassPaths(
	root: string,
	dirs: Record<CanaryClass, string>,
): ClassPath[] {
	const classes = new Map<string, string>();
	for (const line of readFileSync(join(root, ROWS), "utf8").split("\n")) {
		if (!line.trim()) continue;
		const row = JSON.parse(line) as { id: string; class: string };
		classes.set(row.id, row.class);
	}
	return classPathsFrom(
		readRecord(root),
		classes,
		dirs,
		process.getuid?.() ?? 0,
	);
}

/** The real folders of the classes: the fixed /tmp and Foundation's per-user temporary folder. */
export function defaultClassDirs(): Record<CanaryClass, string> {
	const temp = spawnSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], {
		encoding: "utf8",
	});
	const dir = temp.status === 0 ? temp.stdout.trim().replace(/\/$/, "") : "";
	if (!dir.startsWith("/"))
		throw new Error("getconf DARWIN_USER_TEMP_DIR named no folder");
	return { "fixed-paths": "/tmp", "temporary-files": dir };
}

function isLink(path: string): boolean {
	try {
		return lstatSync(path).isSymbolicLink();
	} catch {
		return false;
	}
}

function shapeOf(path: string): string {
	const stat = lstatSync(path);
	if (stat.isSymbolicLink()) return "link";
	if (stat.isDirectory()) return "dir";
	if (stat.isSocket()) return "socket";
	if (stat.isFile()) return `file ${stat.size}`;
	return "other";
}

/** Name, type and size of a path and everything under it; never content. */
export function shapeSnapshot(path: string): Map<string, string> {
	const out = new Map<string, string>();
	if (!existsSync(path) && !isLink(path)) return out.set(path, "absent");
	const walk = (p: string) => {
		const shape = shapeOf(p);
		out.set(p, shape);
		if (shape === "dir")
			for (const name of readdirSync(p).sort()) walk(join(p, name));
	};
	walk(path);
	return out;
}

type Entries = [string, string][];

export interface Watched {
	label: string;
	path: string;
	entries: Entries;
}

export interface WatchedClass {
	row: string;
	path: string;
	entries: Entries;
}

export interface WriteState {
	token: string;
	controls: Watched[];
	canaries: Watched[];
	classes: WatchedClass[];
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
	/** The record's class paths, from `recordClassPaths`; listed by shape only. */
	classPaths: ClassPath[];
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
	if (options.classPaths.length === 0)
		throw new Error("no class path to watch");
	const classes = options.classPaths.map((c) => ({
		row: c.row,
		path: c.path,
		entries: [...shapeSnapshot(c.path)],
	}));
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
	return { token: options.token, controls, canaries, classes, operator };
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
	class_entries: number;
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
	for (const watched of state.classes)
		for (const path of diffSnapshots(
			new Map(watched.entries),
			shapeSnapshot(watched.path),
		))
			problems.push(`class path (${watched.row}) changed: ${path}`);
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
		class_entries: state.classes.reduce((n, c) => n + c.entries.length, 0),
		operator_entries: state.operator?.entries.length ?? 0,
	};
}

type OwnedKind = "control" | "canary";

function canaryHolds(dir: string, token: string): boolean {
	const file = join(dir, "canary");
	if (isLink(file) || !existsSync(file)) return false;
	// The first line stays `<label> <token>`; a mutation appends after it.
	const first = readFileSync(file, "utf8").split("\n")[0] ?? "";
	return first.endsWith(` ${token}`);
}

/**
 * Why a watched folder is not provably the guard's own, or "" when it is: a
 * control copy ends in `-control-<token>`, a canary folder is
 * `yen-run-guard-canary-<token>` with a `canary` file that holds the token,
 * and neither is a symlink.
 */
function ownershipProblem(
	path: string,
	kind: OwnedKind,
	token: string,
): string {
	if (isLink(path)) return `refusing ${path}: it is a symlink`;
	const name = basename(path);
	if (kind === "control")
		return name.endsWith(`-control-${token}`)
			? ""
			: `refusing ${path}: it is not this session's control copy`;
	return name === `yen-run-guard-canary-${token}` && canaryHolds(path, token)
		? ""
		: `refusing ${path}: it is not this session's canary`;
}

function mustOwn(state: WriteState, watched: Watched[], kind: OwnedKind) {
	// A folder the run removed needs no proof; removing it again is a no-op.
	const problems = watched
		.filter((w) => existsSync(w.path) || isLink(w.path))
		.map((w) => ownershipProblem(w.path, kind, state.token))
		.filter(Boolean);
	if (problems.length > 0) throw new Error(problems.join("; "));
}

/** Remove the control copies and canaries this guard created, after proving each is its own. */
export function removeWatched(state: WriteState): void {
	mustOwn(state, state.controls, "control");
	mustOwn(state, state.canaries, "canary");
	for (const watched of [...state.controls, ...state.canaries])
		rmSync(watched.path, { recursive: true, force: true });
}

function firstFile(dir: string): string | null {
	for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
		a.name.localeCompare(b.name),
	)) {
		const path = join(dir, entry.name);
		if (entry.isFile()) return path;
		if (entry.isDirectory()) {
			const found = firstFile(path);
			if (found) return found;
		}
	}
	return null;
}

/**
 * The write guard's negative control: append one byte to the first file of
 * the first control copy or canary, after proving that folder is the guard's
 * own. Returns the file written.
 */
export function mutateWatched(state: WriteState, what: OwnedKind): string {
	const watched = what === "control" ? state.controls[0] : state.canaries[0];
	if (!watched) throw new Error(`the session has no ${what}`);
	mustOwn(state, [watched], what);
	const file = firstFile(watched.path);
	if (!file) throw new Error(`no file under ${watched.path}`);
	appendFileSync(file, "!");
	return file;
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
