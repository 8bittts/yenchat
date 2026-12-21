// Write the admission deviations of the tracked host (`_docs/16-rebuild.md`
// → Tracked host): each file the member-level resolver moves to a later step
// than the recorded order, and each move a build error required, kept by hand
// with the compiler's message as its cause.
//
// Usage: bun scripts/rebuild/55-tracked-order.ts [--check]
//        bun scripts/rebuild/55-tracked-order.ts --learn <build log> --through <order>
//
// --learn reads the compiler's "has no member" and "cannot find in scope"
// errors from a failed step build, finds the files that declare each name,
// and records a build move of the reading file to the latest of them.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { DEVIATIONS_FILE, type Deviation, loadPlan } from "./53-tracked-host";
import { writeChecked } from "./lib/checked-write";
import { argValue, REPO_ROOT } from "./lib/host";
import type { HostFile } from "./lib/tracked-host";
import { declarations, memberOrder, type OrderFile } from "./lib/tracked-order";

const COMPILED = new Set(["overlay", "inherited", "inherited-patched"]);

/** The files a build move's cause names as declarers, as `--learn` writes them. */
function declarersOf(cause: string): string[] {
	const m = /\(declared in ([^)]*)\)$/.exec(cause);
	return m ? (m[1] as string).split(", ") : [];
}

/**
 * Each recorded build move of a planned file, at the current step of the
 * latest declarer its cause names, so a renumbered or removed step cannot
 * leave it pointing at another step. A move whose declarers are all gone,
 * or that no longer moves the file later, is dropped.
 */
export function buildMoves(prior: Deviation[], plan: HostFile[]): Deviation[] {
	const order = new Map(plan.map((f) => [f.path, f.order]));
	const out: Deviation[] = [];
	for (const d of prior) {
		const at = order.get(d.path);
		if (d.source !== "build" || at === undefined) continue;
		const steps = declarersOf(d.cause)
			.map((p) => order.get(p))
			.filter((n): n is number => n !== undefined);
		const to = Math.max(...steps);
		if (steps.length > 0 && to > at)
			out.push({ ...d, recorded_order: at, admitted_order: to });
	}
	return out;
}

/** The deviations file with the resolver's moves recomputed and the build moves kept. */
export function deviations(root: string): Deviation[] {
	const path = join(root, DEVIATIONS_FILE);
	const prior = existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as { deviations: Deviation[] })
				.deviations
		: [];
	const loaded = loadPlan(root, { deviations: false });
	const build = buildMoves(prior, loaded.plan);
	const files: OrderFile[] = loaded.plan
		.filter((f) => f.host && COMPILED.has(f.cls) && f.path.endsWith(".swift"))
		.map((f) => ({
			path: f.path,
			targets: f.targets,
			order: f.order,
			text: readFileSync(join(root, f.host as string), "utf8"),
		}));
	// A build move raises the file's order before the resolver settles, so its readers follow it.
	for (const d of build) {
		const f = files.find((x) => x.path === d.path);
		if (f) f.order = Math.max(f.order, d.admitted_order);
	}
	const recorded = new Map(loaded.plan.map((f) => [f.path, f.order]));
	const out = new Map<string, Deviation>();
	for (const d of build) out.set(d.path, d);
	for (const m of memberOrder(files)) {
		if (
			out.has(m.path) &&
			(out.get(m.path) as Deviation).admitted_order >= m.admitted_order
		)
			continue;
		out.set(m.path, {
			path: m.path,
			recorded_order: recorded.get(m.path) as number,
			admitted_order: m.admitted_order,
			cause: `reads ${m.because.join("; ")}`,
			source: "resolver",
		});
	}
	return [...out.values()].sort((a, b) => a.path.localeCompare(b.path));
}

/** `path:line:col: error: ...` messages naming a member or name the file could not see. */
export function missingNames(
	log: string,
	root: string,
): { reader: string; name: string; message: string }[] {
	const out: { reader: string; name: string; message: string }[] = [];
	const re =
		/^(\/[^:\n]*\.swift):\d+:\d+: error: ([^\n]*(?:has no member '([A-Za-z_][A-Za-z0-9_]*)'|cannot find (?:type )?'([A-Za-z_][A-Za-z0-9_]*)' in scope)[^\n]*)$/gm;
	for (const m of log.matchAll(re)) {
		const file = (m[1] as string).startsWith(`${root}/`)
			? (m[1] as string).slice(root.length + 1)
			: (m[1] as string);
		out.push({
			reader: file,
			name: (m[3] ?? m[4]) as string,
			message: m[2] as string,
		});
	}
	return out;
}

function learn(root: string, logPath: string, through: number): void {
	const loaded = loadPlan(root);
	const byHost = new Map(
		loaded.plan.filter((f) => f.host).map((f) => [f.host as string, f]),
	);
	const path = join(root, DEVIATIONS_FILE);
	const list = (
		JSON.parse(readFileSync(path, "utf8")) as { deviations: Deviation[] }
	).deviations;
	const unplanned = structuredClone(loaded.plan);
	const recorded = new Map(
		loadPlan(root, { deviations: false }).plan.map((f) => [f.path, f.order]),
	);
	let added = 0;
	for (const miss of missingNames(readFileSync(logPath, "utf8"), root)) {
		const reader = byHost.get(miss.reader);
		if (!reader) throw new Error(`${miss.reader}: not a planned host file`);
		const declarers = unplanned.filter(
			(f) =>
				f.host &&
				f.path.endsWith(".swift") &&
				f.path !== reader.path &&
				f.order > through &&
				(() => {
					const d = declarations(
						readFileSync(join(root, f.host as string), "utf8"),
					);
					return (
						d.members.has(miss.name) ||
						d.globals.has(miss.name) ||
						d.types.has(miss.name)
					);
				})(),
		);
		if (declarers.length === 0)
			throw new Error(`${miss.reader}: no later file declares ${miss.name}`);
		const to = Math.max(...declarers.map((f) => f.order));
		const prior = list.find((d) => d.path === reader.path);
		if (prior && prior.admitted_order >= to) continue;
		const cause = `build at order ${through}: ${miss.message} (declared in ${declarers
			.map((f) => f.path)
			.sort()
			.join(", ")})`;
		const entry: Deviation = {
			path: reader.path,
			recorded_order: recorded.get(reader.path) as number,
			admitted_order: to,
			cause,
			source: "build",
		};
		list.splice(list.indexOf(prior as Deviation) >>> 0, prior ? 1 : 0);
		list.push(entry);
		added += 1;
	}
	writeChecked(
		DEVIATIONS_FILE,
		canonicalJson({
			deviations: list.sort((a, b) => a.path.localeCompare(b.path)),
		}),
	);
	console.log(`RAN|tracked-order|learn added=${added}`);
}

function main(): void {
	const log = argValue("--learn");
	if (log) {
		learn(REPO_ROOT, log, Number(argValue("--through")));
		return;
	}
	const list = deviations(REPO_ROOT);
	const text = canonicalJson({ deviations: list });
	const counts = `resolver=${list.filter((d) => d.source === "resolver").length} build=${list.filter((d) => d.source === "build").length}`;
	if (process.argv.includes("--check")) {
		const p = join(REPO_ROOT, DEVIATIONS_FILE);
		const stale = !existsSync(p) || readFileSync(p, "utf8") !== text;
		if (stale) console.log(`FAIL|tracked-order|${DEVIATIONS_FILE}|stale`);
		console.log(
			`${stale ? "FAIL" : "RAN"}|tracked-order|check ${counts} stale=${stale ? 1 : 0}`,
		);
		process.exit(stale ? 1 : 0);
	}
	writeChecked(DEVIATIONS_FILE, text);
	console.log(`RAN|tracked-order|${counts}`);
}

if (import.meta.main) main();
