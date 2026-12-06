// Inventory every source file the reference build read, where each came from
// and which pipeline input changed it (`_docs/16-rebuild.md` -> Source
// inventory).
//
// 1. Replays the overlay pipeline at the reference app commit on a freshly
//    extracted, digest-verified engine archive, with trace-overlays.sh
//    recording which line changed which file.
// 2. Requires the replay to equal the generated tree (`yen-terminal/ghostty`)
//    byte for byte outside its build outputs, so the trace explains the tree.
// 3. Reads the build graph the reference build left in that tree: the Xcode
//    build description and dependency files, and every Zig cache manifest,
//    whose content digests must match the files on disk.
// 4. Writes rows/source-files.jsonl, rows/source-dependencies.jsonl,
//    rows/change-inputs.jsonl and source-inventory.json.
//
// Usage: bun scripts/rebuild/05-source-inventory.ts --work <scratch dir>
//          [--engine-archive <verified archive>] [--mirror <generated tree>]

import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	argValue,
	checkWorkDir,
	download,
	freshDir,
	gitShow,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";
import { differsFromUpstream } from "./lib/inventory-checks";
import {
	changeRow,
	isOverlayCopy,
	isPatchCall,
	mechanismsOf,
	NEUTRALIZE_SOURCE,
	OWNER,
	originOf,
	type SourceFacts,
	sourceRow,
	unknownMechanisms,
	VERSION_SYNC_SOURCE,
} from "./lib/inventory-model";
import { fileHistories, parseTrace, type Trace } from "./lib/overlay-trace";
import {
	BUILD_OUTPUTS,
	isBuildOutput,
	listingSha256,
	rowId,
	treeDigests,
	writeChecked,
} from "./lib/tree";
import { readXcodeGraph, type XcodeGraph } from "./lib/xcode-graph";
import { readZigGraph, type ZigGraph } from "./lib/zig-graph";

const SUMMARY = "rebuild/source-inventory.json";
const SOURCES = "rebuild/rows/source-files.jsonl";
const DEPENDENCIES = "rebuild/rows/source-dependencies.jsonl";
const CHANGES = "rebuild/rows/change-inputs.jsonl";

const REPLICA_PATHS = [
	"scripts",
	"yen-cli",
	"yen-pdfthumb",
	"yen-svgthumb",
	"yen-terminal",
	"yen-thumbcommon",
	"yen-vidthumb",
];
const TEST_TARGETS: [string, string][] = [
	["YENTests", "macos/Tests/"],
	["YENUITests", "macos/YENUITests/"],
];

interface Reference {
	app: { commit: string };
	release: { record_commit: string; record_path: string };
	engine: {
		commit: string;
		source_archive_url: string;
		source_archive_sha256: string;
	};
	vendors: Record<
		string,
		{
			output_sha256?: string;
			source_archive_url?: string;
			source_tarball_sha256?: string;
			source_commit?: string;
			build_input_id?: string;
		}
	>;
}

function engineArchive(work: string, reference: Reference): string {
	const given = argValue("--engine-archive");
	const expected = reference.engine.source_archive_sha256;
	if (!given)
		return download(
			reference.engine.source_archive_url,
			work,
			"engine",
			expected,
		).path;
	if (sha256(readFileSync(given)) !== expected)
		throw new Error("--engine-archive digest does not match the reference");
	return given;
}

function extract(
	archive: string,
	work: string,
	label: string,
	commit: string,
): string {
	const dir = freshDir(work, label);
	mustRun("tar", ["-xzf", archive, "-C", dir]);
	const root = join(dir, `ghostty-${commit}`);
	if (!existsSync(root))
		throw new Error("engine archive did not unpack to ghostty-<commit>");
	return root;
}

/** A scratch copy of the pipeline at the reference app commit, on a pristine engine tree. */
function prepareReplica(
	work: string,
	reference: Reference,
	archive: string,
): string {
	const replica = join(freshDir(work, "replica"), "repo");
	mkdirSync(replica, { recursive: true });
	const tarPath = join(
		work,
		`replica-${reference.app.commit.slice(0, 12)}.tar`,
	);
	mustRun("git", [
		"archive",
		"-o",
		tarPath,
		reference.app.commit,
		...REPLICA_PATHS,
	]);
	mustRun("tar", ["-xf", tarPath, "-C", replica]);
	mkdirSync(join(replica, "public/stable"), { recursive: true });
	writeFileSync(
		join(replica, reference.release.record_path),
		gitShow(reference.release.record_commit, reference.release.record_path),
	);
	renameSync(
		extract(archive, work, "replica-engine", reference.engine.commit),
		join(replica, "yen-terminal/ghostty"),
	);
	return replica;
}

function runTrace(work: string, replica: string): Trace {
	const tracePath = join(work, "overlay-trace.tsv");
	for (const dir of ["home", "tmp"])
		mkdirSync(join(work, dir), { recursive: true });
	const result = run(
		"/bin/bash",
		[
			join(REPO_ROOT, "scripts/rebuild/lib/trace-overlays.sh"),
			replica,
			tracePath,
		],
		{
			env: {
				NODE_ENV: "production",
				PATH: "/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
				HOME: join(work, "home"),
				TMPDIR: join(work, "tmp"),
				LC_ALL: "C",
			},
		},
	);
	writeFileSync(join(work, "overlay-trace.log"), result.stdout + result.stderr);
	if (result.status !== 0)
		throw new Error(
			`overlay replay failed (exit ${result.status}); see overlay-trace.log in the work directory`,
		);
	return parseTrace(tracePath);
}

/** The replay must equal the generated tree outside its build outputs. */
function compareTrees(
	replayed: Map<string, string>,
	mirror: Map<string, string>,
): void {
	const problems: string[] = [];
	for (const [path, sha] of replayed) {
		if (mirror.get(path) !== sha)
			problems.push(
				`${mirror.has(path) ? "differs" : "missing from tree"}: ${path}`,
			);
	}
	for (const path of mirror.keys()) {
		if (!replayed.has(path))
			problems.push(`not produced by the replay: ${path}`);
	}
	if (problems.length > 0) {
		throw new Error(
			`generated tree is not the reference replay (${problems.length}):\n${problems.slice(0, 20).join("\n")}`,
		);
	}
}

class UnitMap {
	readonly units = new Map<string, Set<string>>();
	readonly inspected = new Set<string>();

	add(path: string, unit: string): void {
		const set = this.units.get(path) ?? new Set<string>();
		set.add(unit);
		this.units.set(path, set);
	}
}

function compiledUnits(
	xcode: XcodeGraph,
	zig: ZigGraph,
	finalTree: Map<string, string>,
): UnitMap {
	const map = new UnitMap();
	for (const input of xcode.inputs) map.add(input.path, `xcode:${input.unit}`);
	for (const use of zig.uses) {
		if (!use.path.startsWith("zig-pkg/")) map.add(use.path, use.unit);
	}
	for (const path of map.units.keys()) {
		if (!finalTree.has(path))
			throw new Error(
				`build read ${path}, which the generated tree does not hold`,
			);
	}
	for (const [target, folder] of TEST_TARGETS) {
		for (const path of finalTree.keys()) {
			if (!path.startsWith(folder)) continue;
			map.add(path, `xcode:${target}:membership`);
			map.inspected.add(path);
		}
	}
	return map;
}

function evidenceFor(
	units: Set<string> | undefined,
	inspected: boolean,
): "executed" | "source-inspected" {
	if (!units) return "executed";
	const executed = [...units].some((u) => !u.endsWith(":membership"));
	return executed || !inspected ? "executed" : "source-inspected";
}

function mirrorSourceRows(
	trace: Trace,
	pristine: Map<string, string>,
	finalTree: Map<string, string>,
	units: UnitMap,
): { rows: Row[]; inheritedUncompiled: number } {
	const { present, removed } = fileHistories(trace, [...pristine.keys()]);
	const rows: Row[] = [];
	let inheritedUncompiled = 0;
	for (const [path, sha] of finalTree) {
		const origin = originOf(sha, present.get(path), pristine);
		const pathUnits = units.units.get(path);
		// An unchanged file the build did not read needs no row. A renamed one
		// does: its path is a difference from upstream.
		const unchanged =
			origin.origin === "inherited" && origin.upstream_path === path;
		if (!pathUnits && unchanged) {
			inheritedUncompiled += 1;
			continue;
		}
		const facts: SourceFacts = {
			path,
			units: [...(pathUnits ?? [])].sort(),
			evidence: evidenceFor(pathUnits, units.inspected.has(path)),
			sha256: sha,
			origin,
			mechanisms: mechanismsOf(trace, present.get(path), path),
		};
		rows.push(sourceRow("mirror", facts));
	}
	for (const [path, history] of removed) {
		if (finalTree.has(path)) continue;
		rows.push(
			sourceRow("mirror", {
				path,
				units: [],
				evidence: "executed",
				sha256: null,
				origin: originOf(undefined, history, pristine),
				mechanisms: mechanismsOf(trace, history, path),
			}),
		);
	}
	return { rows, inheritedUncompiled };
}

/** Thumbnailer sources, read from the shared build recipe the helpers call. */
function thumbnailerRows(replica: string): {
	rows: Row[];
	helpers: Map<string, string[]>;
} {
	const recipe = readFileSync(
		join(replica, "scripts/lib/build-thumb.sh"),
		"utf8",
	);
	const shared = /SHARED_SRC="\.\.\/([^"]+)"/.exec(recipe)?.[1];
	const objc = /\s\.\.\/(\S+\.m)\s/.exec(recipe)?.[1];
	if (!shared || !objc)
		throw new Error("build-thumb.sh no longer names its shared sources");
	const helpers = new Map<string, string[]>();
	const rows: Row[] = [];
	const tools = readdirSync(replica)
		.filter((name) => /^yen-[a-z]+thumb$/.test(name))
		.sort();
	for (const tool of tools) {
		const build = readFileSync(join(replica, tool, "build.sh"), "utf8");
		if (!build.includes("build-thumb.sh")) continue;
		const sources = [`${tool}/main.swift`, shared, objc];
		helpers.set(tool, sources);
		for (const path of sources) {
			const unit = `thumb:${tool}:${path.endsWith(".m") ? "objc" : "swift"}`;
			rows.push({ path, unit, tool });
		}
	}
	const merged = new Map<string, { units: Set<string>; tools: Set<string> }>();
	for (const r of rows) {
		const entry = merged.get(String(r.path)) ?? {
			units: new Set(),
			tools: new Set(),
		};
		entry.units.add(String(r.unit));
		entry.tools.add(String(r.tool));
		merged.set(String(r.path), entry);
	}
	const out = [...merged].map(([path, entry]) =>
		sourceRow("repo", {
			path,
			units: [...entry.units].sort(),
			evidence: "source-inspected",
			sha256: sha256(readFileSync(join(replica, path))),
			origin: {
				origin: "yen-owned",
				upstream_path: null,
				upstream_sha256: null,
			},
			mechanisms: [...entry.tools].sort().map((tool) => `helper:${tool}`),
		}),
	);
	return { rows: out, helpers };
}

function dependencyRows(zig: ZigGraph, mirror: string): Row[] {
	const packages = new Map<
		string,
		{ files: Set<string>; units: Set<string> }
	>();
	for (const use of zig.uses) {
		const match = /^zig-pkg\/([^/]+)\/(.+)$/.exec(use.path);
		if (!match) continue;
		const name = match[1] as string;
		const entry = packages.get(name) ?? { files: new Set(), units: new Set() };
		entry.files.add(match[2] as string);
		entry.units.add(
			use.unit.startsWith("zig:compile:") ? "zig:compile" : use.unit,
		);
		packages.set(name, entry);
	}
	const manifests = zonManifests(mirror);
	return [...packages].map(([name, entry]) => {
		const files = [...entry.files].sort();
		const listing = files
			.map(
				(f) =>
					`${f}\t${sha256(readFileSync(join(mirror, "zig-pkg", name, f)))}\n`,
			)
			.join("");
		return {
			id: rowId("DEP", name),
			owner: OWNER,
			evidence: "executed",
			package: name,
			files: files.length,
			files_sha256: sha256(listing),
			units: [...entry.units].sort(),
			declared_in: manifests
				.filter((m) => m.text.includes(name))
				.map((m) => m.path),
			origin: "inherited",
		};
	});
}

/** Every build.zig.zon in the generated tree and at the top of each fetched package. */
function zonManifests(mirror: string): { path: string; text: string }[] {
	const paths = [...treeDigests(mirror, isBuildOutput).keys()].filter((rel) =>
		rel.endsWith("build.zig.zon"),
	);
	for (const name of readdirSync(join(mirror, "zig-pkg")).sort()) {
		if (existsSync(join(mirror, "zig-pkg", name, "build.zig.zon")))
			paths.push(`zig-pkg/${name}/build.zig.zon`);
	}
	return paths
		.sort()
		.map((path) => ({ path, text: readFileSync(join(mirror, path), "utf8") }));
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const mirror =
		argValue("--mirror") ?? join(REPO_ROOT, "yen-terminal/ghostty");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as Reference;
	const archive = engineArchive(work, reference);
	const pristineRoot = extract(
		archive,
		work,
		"pristine",
		reference.engine.commit,
	);
	const replica = prepareReplica(work, reference, archive);
	const trace = runTrace(work, replica);
	const pristine = treeDigests(pristineRoot);
	const finalTree = treeDigests(join(replica, "yen-terminal/ghostty"));
	const mirrorTree = treeDigests(mirror, isBuildOutput);
	compareTrees(finalTree, mirrorTree);
	const xcode = readXcodeGraph(mirror);
	const zig = readZigGraph(mirror, xcode.buildRoot);
	const units = compiledUnits(xcode, zig, finalTree);
	const mirrorRows = mirrorSourceRows(trace, pristine, finalTree, units);
	const thumbs = thumbnailerRows(replica);
	const zmx = zmxReplay(work, replica, reference);
	const sources = [...mirrorRows.rows, ...thumbs.rows, ...zmx.rows];
	const changes = buildChangeRows({
		replica,
		mirror,
		trace,
		reference,
		xcode,
		thumbs: thumbs.helpers,
		sources,
		zmx,
	});
	const unknown = unknownMechanisms(sources, changes);
	if (unknown.length > 0)
		throw new Error(
			`mechanisms without a change-input row: ${unknown.join(", ")}`,
		);
	const dependencies = dependencyRows(zig, mirror);
	const files: [string, string][] = [
		[SOURCES, canonicalJsonl(sources)],
		[DEPENDENCIES, canonicalJsonl(dependencies)],
		[CHANGES, canonicalJsonl(changes)],
	];
	const summary = summarize({
		reference,
		trace,
		xcode,
		zig,
		mirrorTree,
		pristine,
		mirrorRows,
		files,
		sources,
		changes,
	});
	for (const [path, text] of files) writeChecked(path, text);
	writeChecked(SUMMARY, canonicalJson(summary));
	console.log(
		`RAN|source-inventory|sources=${sources.length} dependencies=${dependencies.length} changes=${changes.length} trace_steps=${trace.steps.size} zig_manifests=${zig.manifests} zig_verified_files=${zig.verifiedFiles}`,
	);
}

// ---------------------------------------------------------------------------
// Change inputs

interface ChangeContext {
	replica: string;
	mirror: string;
	trace: Trace;
	reference: Reference;
	xcode: XcodeGraph;
	thumbs: Map<string, string[]>;
	sources: Row[];
	zmx: ZmxReplay;
}

function listFiles(root: string, rel = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, rel || ".")).sort()) {
		const child = rel ? `${rel}/${name}` : name;
		const stat = lstatSync(join(root, child));
		if (stat.isDirectory()) out.push(...listFiles(root, child));
		else out.push(child);
	}
	return out;
}

function usage(sources: Row[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const row of sources) {
		for (const m of row.mechanisms as string[])
			counts.set(m, (counts.get(m) ?? 0) + 1);
	}
	return counts;
}

function stepEvents(
	trace: Trace,
): Map<number, { path: string; kind: string }[]> {
	const out = new Map<number, { path: string; kind: string }[]>();
	for (const event of trace.events) {
		const list = out.get(event.step) ?? [];
		list.push({ path: event.path, kind: event.kind });
		out.set(event.step, list);
	}
	return out;
}

function overlayRows(ctx: ChangeContext, used: Map<string, number>): Row[] {
	const root = join(ctx.replica, "yen-terminal/overlays");
	const pairs = pairEntries(ctx.replica);
	const events = stepEvents(ctx.trace);
	const copy = [...ctx.trace.steps.values()].find(isOverlayCopy);
	if (!copy) throw new Error("the replay never ran the overlay copy");
	const copied = new Map(
		(events.get(copy.n) ?? []).map((e) => [e.path, e.kind]),
	);
	const finalRoot = join(ctx.replica, "yen-terminal/ghostty");
	return listFiles(root).map((rel) => {
		const sha = sha256(readFileSync(join(root, rel)));
		const finalPath = join(finalRoot, rel);
		const kind = copied.get(rel);
		return changeRow("overlay-file", `overlay:${rel}`, {
			path: `yen-terminal/overlays/${rel}`,
			sha256: sha,
			target: rel,
			copy_effect:
				kind === "ADD" ? "added" : kind === "MOD" ? "replaced" : "unchanged",
			final_matches_overlay:
				existsSync(finalPath) && sha256(readFileSync(finalPath)) === sha,
			pair: pairs.has(rel),
			files: used.get(`overlay:${rel}`) ?? 0,
		});
	});
}

function pairEntries(replica: string): Map<string, string> {
	const out = new Map<string, string>();
	for (const line of readFileSync(
		join(replica, "yen-terminal/.overlay-upstream-pairs.txt"),
		"utf8",
	).split("\n")) {
		if (line.length === 0 || line.startsWith("#")) continue;
		const [path, sha] = line.split("\t");
		if (path && sha) out.set(path, sha);
	}
	return out;
}

function pairRows(ctx: ChangeContext, sourceByPath: Map<string, Row>): Row[] {
	return [...pairEntries(ctx.replica)].map(([path, pinned]) => {
		const source = sourceByPath.get(path);
		return changeRow("replacement-pair", `pair:${path}`, {
			path,
			pinned_upstream_sha256: pinned,
			upstream_path: source?.upstream_path ?? null,
			upstream_matches_pin: source?.upstream_sha256 === pinned,
			overlay_replaces: ((source?.mechanisms as string[]) ?? []).includes(
				`overlay:${path}`,
			),
		});
	});
}

function patchRows(ctx: ChangeContext, used: Map<string, number>): Row[] {
	const plan = JSON.parse(
		readFileSync(
			join(ctx.replica, "scripts/lib/overlay-patch-plan.json"),
			"utf8",
		),
	) as Record<string, { target: string; arguments: string[] }>;
	const events = stepEvents(ctx.trace);
	const calls = new Map<string, { site: string; changed: number }[]>();
	for (const step of ctx.trace.steps.values()) {
		const key = isPatchCall(step);
		if (!key) continue;
		const list = calls.get(key) ?? [];
		list.push({
			site: `${step.source}:${step.line}`,
			changed: (events.get(step.n) ?? []).length,
		});
		calls.set(key, list);
	}
	return Object.entries(plan).map(([key, entry]) => {
		const sites = calls.get(key) ?? [];
		return changeRow("patch-plan", `patch:${key}`, {
			target: entry.target.replace(/^ghostty\//, ""),
			blocks: [...new Set(entry.arguments.flatMap(patchBlocks))].sort(),
			call_sites: [...new Set(sites.map((s) => s.site))].sort(),
			changed_files: sites.reduce((sum, s) => sum + s.changed, 0),
			files: used.get(`patch:${key}`) ?? 0,
		});
	});
}

function patchBlocks(arg: string): string[] {
	return arg
		.split(":::")
		.filter((part) => part.startsWith("@$PATCHES_DIR/"))
		.map(
			(part) => `scripts/lib/patches/${part.slice("@$PATCHES_DIR/".length)}`,
		);
}

function phaseFiles(replica: string): string[] {
	const text = readFileSync(
		join(replica, "yen-terminal/apply-overlays.sh"),
		"utf8",
	);
	const block = /OVERLAY_PHASES=\(([\s\S]*?)\)/.exec(text)?.[1];
	if (!block)
		throw new Error("apply-overlays.sh no longer lists OVERLAY_PHASES");
	return [...block.matchAll(/"([0-9]{2}-[a-z-]+\.sh)"/g)].map(
		(m) => `scripts/lib/overlay-phases/${m[1]}`,
	);
}

function phaseRows(ctx: ChangeContext): Row[] {
	const events = stepEvents(ctx.trace);
	return phaseFiles(ctx.replica).map((file, index) => {
		const steps = [...ctx.trace.steps.values()].filter(
			(s) => s.source === file,
		);
		const sites = new Set(steps.map((s) => s.line));
		const changing = new Set(
			steps
				.filter((s) => (events.get(s.n) ?? []).length > 0)
				.map((s) => s.line),
		);
		return changeRow("overlay-phase", `phase:${file}`, {
			path: file,
			order: index + 1,
			sha256: sha256(readFileSync(join(ctx.replica, file))),
			traced_call_sites: sites.size,
			changing_call_sites: changing.size,
		});
	});
}

function stepRows(ctx: ChangeContext, used: Map<string, number>): Row[] {
	const events = stepEvents(ctx.trace);
	const sites = new Map<
		string,
		{ source: string; line: number; command: string; changed: Set<string> }
	>();
	for (const step of ctx.trace.steps.values()) {
		if (
			step.source === NEUTRALIZE_SOURCE ||
			step.source === VERSION_SYNC_SOURCE
		)
			continue;
		if (isPatchCall(step) || isOverlayCopy(step)) continue;
		const changed = events.get(step.n) ?? [];
		if (changed.length === 0) continue;
		const key = `step:${step.source}:${step.line}`;
		const entry = sites.get(key) ?? {
			source: step.source,
			line: step.line,
			command: step.command,
			changed: new Set(),
		};
		for (const e of changed) entry.changed.add(e.path);
		sites.set(key, entry);
	}
	return [...sites].map(([key, site]) => {
		const lines = readFileSync(join(ctx.replica, site.source), "utf8").split(
			"\n",
		);
		const text = lines[site.line - 1] ?? "";
		return changeRow("inline-edit", key, {
			path: site.source,
			line: site.line,
			line_sha256: sha256(text),
			command: site.command.trim().slice(0, 160),
			changed_files: site.changed.size,
			files: used.get(key) ?? 0,
		});
	});
}

function vendorStepRows(used: Map<string, number>): Row[] {
	return [
		changeRow("vendor-step", "vendor:neutralize-agent-files", {
			path: "scripts/10-update-ghostty.sh",
			function: "neutralize_vendored_agent_files",
			files: used.get("vendor:neutralize-agent-files") ?? 0,
		}),
		changeRow("vendor-step", "vendor:version-sync", {
			path: "scripts/02-sync-versions.sh",
			function: null,
			files: used.get("vendor:version-sync") ?? 0,
		}),
	];
}

function targetRows(ctx: ChangeContext): Row[] {
	const project = JSON.parse(
		mustRun("plutil", [
			"-convert",
			"json",
			"-o",
			"-",
			join(ctx.mirror, "macos/YEN.xcodeproj/project.pbxproj"),
		]),
	) as { objects: Record<string, Record<string, unknown>> };
	const rows: Row[] = [];
	for (const object of Object.values(project.objects)) {
		if (object.isa !== "PBXNativeTarget") continue;
		const groups = (
			(object.fileSystemSynchronizedGroups as string[]) ?? []
		).map((id) => String(project.objects[id]?.path ?? ""));
		rows.push(
			changeRow("xcode-target", `target:${object.name}`, {
				name: object.name,
				product_type: object.productType,
				synchronized_folders: groups.sort(),
				in_release_graph: ctx.xcode.targets.includes(String(object.name)),
			}),
		);
	}
	return rows;
}

function trackedFileRows(
	ctx: ChangeContext,
	kind: string,
	prefix: string,
	dir: string,
): Row[] {
	return listFiles(join(ctx.replica, dir)).map((rel) =>
		changeRow(kind, `${prefix}:${dir}/${rel}`, {
			path: `${dir}/${rel}`,
			sha256: sha256(readFileSync(join(ctx.replica, dir, rel))),
		}),
	);
}

function helperRows(ctx: ChangeContext, used: Map<string, number>): Row[] {
	const rows = [...ctx.thumbs].map(([tool, sources]) =>
		changeRow("helper", `helper:${tool}`, {
			path: `${tool}/build.sh`,
			sources,
			files: used.get(`helper:${tool}`) ?? 0,
		}),
	);
	for (const [name, pin] of Object.entries(ctx.reference.vendors)) {
		if (name === "ghostty") continue;
		rows.push(
			changeRow("vendored-binary", `vendor-binary:${name}`, {
				name,
				output_sha256: pin.output_sha256 ?? null,
				pin: "rebuild/reference.json",
			}),
		);
	}
	return rows;
}

/** The anchors patch_zmx_source in 48-vendor-zmx.sh applies, one key per anchor, numbered per file. */
function zmxAnchors(replica: string): {
	body: string;
	keys: Map<string, string[]>;
} {
	const text = readFileSync(join(replica, "scripts/48-vendor-zmx.sh"), "utf8");
	const fn = /^patch_zmx_source\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	const anchor = /^patch_anchor\(\) \{[\s\S]*?^\}/m.exec(text)?.[0];
	if (!fn || !anchor)
		throw new Error(
			"48-vendor-zmx.sh no longer defines patch_zmx_source and patch_anchor",
		);
	const files = [
		...fn.matchAll(/(?:patch_anchor |python3 - )"\$source_dir\/([^"]+)"/g),
	].map((m) => m[1] as string);
	const keys = new Map<string, string[]>();
	for (const file of files) {
		const list = keys.get(file) ?? [];
		list.push(`zmx-patch:${file}#${list.length + 1}`);
		keys.set(file, list);
	}
	return { body: `${anchor}\n${fn}\n`, keys };
}

interface ZmxReplay {
	rows: Row[];
	keys: Map<string, string[]>;
}

/**
 * Apply patch_zmx_source, read from the tracked script, to the pinned zmx
 * source archive in scratch, and record every file it changed. A changed file
 * no anchor names fails.
 */
interface ZmxPin {
	source_archive_url: string;
	source_tarball_sha256: string;
	source_commit: string;
	build_input_id: string;
}

function zmxPin(reference: Reference): ZmxPin {
	const pin = reference.vendors.zmx ?? {};
	const fields = [
		"source_archive_url",
		"source_tarball_sha256",
		"source_commit",
		"build_input_id",
	] as const;
	if (fields.some((f) => !pin[f]))
		throw new Error("rebuild/reference.json has no zmx source pin");
	return pin as ZmxPin;
}

/** Run patch_zmx_source on a fresh copy of the zmx source, from an empty environment. */
function applyZmxPatch(
	work: string,
	replica: string,
	pin: ZmxPin,
	dir: string,
): Map<string, string[]> {
	const { body, keys } = zmxAnchors(replica);
	const script = join(work, "zmx-patch.sh");
	writeFileSync(
		script,
		`set -euo pipefail\nENGINE_ID=${JSON.stringify(pin.build_input_id)}\n${body}patch_zmx_source "$1"\n`,
	);
	const result = run("/bin/bash", [script, dir], {
		env: {
			NODE_ENV: "production",
			PATH: "/usr/bin:/bin:/opt/homebrew/bin",
			HOME: join(work, "home"),
			LC_ALL: "C",
		},
	});
	if (result.status !== 0)
		throw new Error(`zmx patch replay failed: ${result.stderr.slice(0, 400)}`);
	return keys;
}

function zmxSourceRow(
	path: string,
	sha: string,
	upstream: string | undefined,
	mechanisms: string[],
): Row {
	return sourceRow("zmx", {
		path,
		units: [],
		evidence: "executed",
		sha256: sha,
		origin: {
			origin: upstream ? "patched" : "yen-owned",
			upstream_path: upstream ? path : null,
			upstream_sha256: upstream ?? null,
		},
		mechanisms,
	});
}

/**
 * Apply patch_zmx_source, read from the tracked script, to the pinned zmx
 * source archive in scratch, and record every file it changed. A changed file
 * no anchor names fails, and so does an anchor file left unchanged.
 */
function zmxReplay(
	work: string,
	replica: string,
	reference: Reference,
): ZmxReplay {
	const pin = zmxPin(reference);
	const archive = download(
		pin.source_archive_url,
		work,
		"zmx",
		pin.source_tarball_sha256,
	).path;
	const unpack = (label: string) => {
		const dir = freshDir(work, label);
		mustRun("tar", ["-xzf", archive, "-C", dir]);
		return join(dir, `zmx-${pin.source_commit}`);
	};
	const pristineDir = unpack("zmx-pristine");
	const patchedDir = unpack("zmx-patched");
	const keys = applyZmxPatch(work, replica, pin, patchedDir);
	const before = treeDigests(pristineDir);
	const changed = [...treeDigests(patchedDir)].filter(
		([path, sha]) => before.get(path) !== sha,
	);
	const rows = changed.map(([path, sha]) => {
		const mechanisms = keys.get(path);
		if (!mechanisms)
			throw new Error(`zmx patch changed ${path}, which no anchor names`);
		return zmxSourceRow(path, sha, before.get(path), mechanisms);
	});
	const missed = [...keys.keys()].filter(
		(path) => !changed.some(([p]) => p === path),
	);
	if (missed.length > 0)
		throw new Error(`zmx anchor files left unchanged: ${missed.join(", ")}`);
	return { rows, keys };
}

function zmxPatchRows(zmx: ZmxReplay, reference: Reference): Row[] {
	return [...zmx.keys].flatMap(([file, keys]) =>
		keys.map((key) =>
			changeRow("zmx-patch", key, {
				path: "scripts/48-vendor-zmx.sh",
				target: file,
				upstream_commit: reference.vendors.zmx?.source_commit ?? null,
				files: 1,
			}),
		),
	);
}

function buildChangeRows(ctx: ChangeContext): Row[] {
	const used = usage(ctx.sources);
	const byPath = new Map(
		ctx.sources
			.filter((r) => r.root === "mirror")
			.map((r) => [String(r.path), r]),
	);
	const rows = [
		...overlayRows(ctx, used),
		...pairRows(ctx, byPath),
		...patchRows(ctx, used),
		...phaseRows(ctx),
		...stepRows(ctx, used),
		...vendorStepRows(used),
		...targetRows(ctx),
		...trackedFileRows(ctx, "cli-file", "cli", "yen-cli"),
		...trackedFileRows(
			ctx,
			"customization-file",
			"custom",
			"yen-terminal/customizations",
		),
		...trackedFileRows(
			ctx,
			"bundle-phase",
			"bundle-phase",
			"scripts/lib/bundle-resource-phases",
		),
		...helperRows(ctx, used),
		...zmxPatchRows(ctx.zmx, ctx.reference),
	];
	return rows;
}

// ---------------------------------------------------------------------------
// Summary

interface SummaryInput {
	reference: Reference;
	trace: Trace;
	xcode: XcodeGraph;
	zig: ZigGraph;
	mirrorTree: Map<string, string>;
	pristine: Map<string, string>;
	mirrorRows: { rows: Row[]; inheritedUncompiled: number };
	files: [string, string][];
	sources: Row[];
	changes: Row[];
}

function count<T>(
	items: T[],
	key: (item: T) => string,
): Record<string, number> {
	const out: Record<string, number> = {};
	for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
	return out;
}

function unusedInputs(changes: Row[]): Record<string, string[]> {
	const pick = (kind: string, test: (row: Row) => boolean) =>
		changes
			.filter((r) => r.kind === kind && test(r))
			.map((r) => String(r.key))
			.sort();
	return {
		overlay_files: pick("overlay-file", (r) => r.files === 0),
		patch_plan: pick("patch-plan", (r) => r.files === 0),
		replacement_pairs: pick(
			"replacement-pair",
			(r) => r.overlay_replaces !== true,
		),
	};
}

function summarize(input: SummaryInput): Record<string, unknown> {
	const mirrorSources = input.sources.filter((r) => r.root === "mirror");
	const compiled = mirrorSources.filter(
		(r) => (r.units as string[]).length > 0,
	);
	const unattributed = mirrorSources
		.filter(
			(r) => differsFromUpstream(r) && (r.mechanisms as string[]).length === 0,
		)
		.map((r) => String(r.path));
	return {
		evidence: "executed",
		reference: {
			app_commit: input.reference.app.commit,
			engine_commit: input.reference.engine.commit,
		},
		script: "scripts/rebuild/05-source-inventory.ts",
		trace: {
			steps: input.trace.steps.size,
			changing_steps: new Set(input.trace.events.map((e) => e.step)).size,
			events: input.trace.events.length,
		},
		tree: {
			build_outputs_excluded: BUILD_OUTPUTS,
			files: input.mirrorTree.size,
			listing_sha256: listingSha256(input.mirrorTree),
			pristine_files: input.pristine.size,
			inherited_not_compiled: input.mirrorRows.inheritedUncompiled,
		},
		build_graph: {
			xcode_description: input.xcode.buildDescription,
			xcode_configuration: input.xcode.configuration,
			xcode_targets: input.xcode.targets,
			xcode_generated_sources: input.xcode.generatedSources,
			xcode_outside_inputs: input.xcode.outsideInputs,
			zig_manifests: input.zig.manifests,
			zig_unfinalized_manifests: input.zig.unfinalized,
			zig_verified_files: input.zig.verifiedFiles,
			zig_toolchain_inputs: input.zig.toolchainInputs,
			zig_generated_inputs: input.zig.generatedInputs,
			zig_system_inputs: input.zig.systemInputs,
			compiled_mirror_files: compiled.length,
		},
		counts: {
			sources_by_origin: count(input.sources, (r) => `${r.root}:${r.origin}`),
			changes_by_kind: count(input.changes, (r) => String(r.kind)),
		},
		unattributed,
		unused: unusedInputs(input.changes),
		sets: Object.fromEntries(
			input.files.map(([path, text]) => [path, sha256(text)]),
		),
	};
}

main();
