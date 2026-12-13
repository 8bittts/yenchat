// The processes a terminal-link click hands off to: a default browser or mail
// handler that LaunchServices starts for the copy. Such an app can write under
// the fixture home and outlive the run. The harness finds each new process
// that holds a fixture file, and it owns one only on positive proof: the
// process is new, outside the copy's tree, and its own environment holds this
// run's fixture home. It ends only those by pid; any other new holder is
// recorded, never signaled, and fails the run while it still runs
// (`_docs/16-rebuild.md` → Captures). Nothing here reads a name; only pids,
// parents, paths and environments.

export interface Proc {
	pid: number;
	ppid: number;
	comm: string;
}

/** The root pid and every descendant of it in the table. */
export function treeOf(root: number, table: Proc[]): Set<number> {
	const tree = new Set<number>([root]);
	let grew = true;
	while (grew) {
		grew = false;
		for (const p of table) {
			if (!tree.has(p.pid) && tree.has(p.ppid)) {
				tree.add(p.pid);
				grew = true;
			}
		}
	}
	return tree;
}

/** The outermost `.app` bundle of an executable path, or null. */
export function outermostApp(comm: string): string | null {
	const at = comm.indexOf(".app/");
	return at < 0 ? null : comm.slice(0, at + 4);
}

/**
 * The new processes that hold a fixture file: absent from the snapshot taken
 * before the clicks, outside the copy's tree and bundle. `owned` lists those
 * with positive proof of this run; `unowned` the rest, which are never
 * signaled.
 */
export function classifyHolders(input: {
	table: Proc[];
	before: Set<number>;
	copyPid: number;
	copyPaths: string[];
	holds: (pid: number) => boolean;
	owned: (pid: number) => boolean;
}): { owned: number[]; unowned: number[] } {
	const copyTree = treeOf(input.copyPid, input.table);
	const owned: number[] = [];
	const unowned: number[] = [];
	for (const p of input.table) {
		if (input.before.has(p.pid) || copyTree.has(p.pid)) continue;
		if (input.copyPaths.some((path) => p.comm.startsWith(path))) continue;
		if (!input.holds(p.pid)) continue;
		(input.owned(p.pid) ? owned : unowned).push(p.pid);
	}
	return { owned, unowned };
}

export interface EndDeps {
	alive: (pid: number) => boolean;
	/** Whether the pid still runs the process that was found. */
	same: (pid: number) => boolean;
	term: (pid: number) => void;
	sleep: (ms: number) => void;
	now: () => number;
}

/** Parents before their children, so a helper can exit with its app. */
function parentsFirst(pids: number[], table: Proc[]): number[] {
	const set = new Set(pids);
	const parent = new Map(table.map((p) => [p.pid, p.ppid]));
	const depth = (pid: number): number => {
		let d = 0;
		let at = parent.get(pid);
		while (at !== undefined && set.has(at) && d < pids.length) {
			d++;
			at = parent.get(at);
		}
		return d;
	};
	return [...pids].sort((a, b) => depth(a) - depth(b) || a - b);
}

/**
 * Send SIGTERM to each owned hand-off that still runs as found, parents
 * first, then wait up to `boundMs`. A pid that is gone, or no longer the
 * found process, has ended; ESRCH from the signal means the same. EPERM, or
 * a found process that still runs after the bound, signaled or not, is stuck.
 */
export function endHandoffs(
	owned: number[],
	table: Proc[],
	deps: EndDeps,
	boundMs: number,
): { ended: number[]; stuck: number[] } {
	const live = (pid: number) => deps.alive(pid) && deps.same(pid);
	const ended: number[] = [];
	const stuck: number[] = [];
	const signaled: number[] = [];
	for (const pid of parentsFirst(owned, table)) {
		if (!live(pid)) {
			ended.push(pid);
			continue;
		}
		try {
			deps.term(pid);
			signaled.push(pid);
		} catch (error) {
			if ((error as { code?: string }).code === "ESRCH") ended.push(pid);
			else stuck.push(pid);
		}
	}
	const deadline = deps.now() + boundMs;
	while (deps.now() < deadline && signaled.some(live)) deps.sleep(100);
	for (const pid of signaled) (live(pid) ? stuck : ended).push(pid);
	return { ended, stuck };
}

/** The `.app` bundles that had a process among the given pids. */
export function appsOf(pids: Set<number>, table: Proc[]): Set<string> {
	const apps = new Set<string>();
	for (const p of table) {
		const app = pids.has(p.pid) ? outermostApp(p.comm) : null;
		if (app) apps.add(app);
	}
	return apps;
}
