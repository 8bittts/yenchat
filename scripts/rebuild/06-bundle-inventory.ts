// Trace every path, Info.plist key and entitlement of the reference bundle to
// the step that produced it (`_docs/16-rebuild.md` -> Bundle inventory).
//
// 1. Requires the generated tree's installed app (`zig-out/YEN.app`) to hold
//    the same files, byte for byte, as the captured release bundle, so the
//    local build intermediates describe the release.
// 2. A path the Xcode build description lists as a task output is produced by
//    that task; a path the Xcode product lacks was added by a bundle-resource
//    phase, matched by the destination the phase script writes; a code
//    signature is produced by signing.
// 3. Each Info.plist key and entitlement is compared with its source file and
//    with the pristine upstream file at the engine pin.
// 4. Writes rows/bundle-paths.jsonl, rows/bundle-info-plist.jsonl,
//    rows/bundle-entitlements.jsonl and bundle-inventory.json, which holds the
//    digest of each set. Run 05-source-inventory.ts first: origins come from
//    rows/source-files.jsonl.
//
// Usage: bun scripts/rebuild/06-bundle-inventory.ts --work <scratch dir>
//          [--engine-archive <verified archive>] [--mirror <generated tree>]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	canonicalLine,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import {
	argValue,
	checkWorkDir,
	download,
	freshDir,
	mustRun,
	REPO_ROOT,
} from "./lib/host";
import { OWNER } from "./lib/inventory-model";
import { rowId, writeChecked } from "./lib/tree";
import { readXcodeGraph } from "./lib/xcode-graph";

const PATHS = "rebuild/rows/bundle-paths.jsonl";
const PLIST = "rebuild/rows/bundle-info-plist.jsonl";
const ENTITLEMENTS = "rebuild/rows/bundle-entitlements.jsonl";
const SUMMARY = "rebuild/bundle-inventory.json";
const CAPTURE = "rebuild/captures/reference-artifact.json";
const CAPTURE_FILES = "rebuild/captures/reference-artifact-files.jsonl";
const SOURCES = "rebuild/rows/source-files.jsonl";
const PHASES_DIR = "scripts/lib/bundle-resource-phases";
const SIGN_SCRIPT = "scripts/lib/finalize-build-phases/03-sign.sh";
const ARM64_GATE = "scripts/lib/required-app-bins.sh";
const XCODE_APP = "macos/build/ReleaseLocal/YEN.app";
const INSTALLED_APP = "zig-out/YEN.app";

interface CaptureFile {
	path: string;
	type: "file" | "dir" | "symlink";
	sha256?: string;
	target?: string;
}

interface Capture {
	app: {
		info_plist: Record<string, unknown>;
		entitlements: Record<string, unknown>;
		macho: { path: string; archs: string[] }[];
	};
}

interface Reference {
	app: { commit: string };
	engine: {
		commit: string;
		source_archive_url: string;
		source_archive_sha256: string;
	};
}

interface Producer {
	producer: string;
	producer_input: string | null;
	evidence: "executed" | "source-inspected";
}

function readJsonl<T>(path: string): T[] {
	return readFileSync(join(REPO_ROOT, path), "utf8")
		.split("\n")
		.filter((line) => line.length > 0)
		.map((line) => JSON.parse(line) as T);
}

function plistJson(path: string): Record<string, unknown> {
	return JSON.parse(
		mustRun("plutil", ["-convert", "json", "-o", "-", path]),
	) as Record<string, unknown>;
}

/** The installed app must be the captured release, file for file. */
function requireReleaseBuild(mirror: string, files: CaptureFile[]): void {
	const problems: string[] = [];
	for (const file of files) {
		const local = join(mirror, INSTALLED_APP, file.path);
		if (!existsSync(local)) problems.push(`missing: ${file.path}`);
		else if (
			file.type === "file" &&
			sha256(readFileSync(local)) !== file.sha256
		)
			problems.push(`differs: ${file.path}`);
	}
	if (problems.length > 0) {
		throw new Error(
			`installed app is not the captured release (${problems.length}):\n${problems.slice(0, 20).join("\n")}`,
		);
	}
}

// ---------------------------------------------------------------------------
// Xcode outputs

interface XcodeOutput {
	task: string;
	target: string;
	input: string | null;
}

interface XcodeCommand {
	description?: string;
	inputs?: string[];
	outputs?: string[];
}

const SKIPPED_TASKS = new Set(["", "MkDir", "Touch"]);

function commandTarget(description: string): string {
	return (
		/ReleaseLocal\/([A-Za-z]+)\.build\//.exec(description)?.[1] ??
		/\(in target '([A-Za-z]+)'/.exec(description)?.[1] ??
		"YEN"
	);
}

// Tasks whose only listing of a bundle output is a virtual node named after
// the task, `<Task path>`. Other tasks' virtual nodes (CodeSign, Copy) shadow
// outputs they also list as real paths, so only these are read.
const VIRTUAL_OUTPUT_TASKS = new Set(["ExtractAppIntentsMetadata"]);

/** A task output inside the Xcode product as a bundle path; null for anything else. */
function bundleRel(raw: string, prefix: string, task: string): string | null {
	const virtual = `<${task} `;
	const output = (
		VIRTUAL_OUTPUT_TASKS.has(task) && raw.startsWith(virtual)
			? raw.slice(virtual.length)
			: raw
	).replace(/>$/, "");
	if (!output.startsWith(prefix)) return null;
	return `Contents/${output.slice(prefix.length).replace(/^Contents\//, "")}`.replace(
		/\/$/,
		"",
	);
}

function xcodeOutputs(
	mirror: string,
	buildRoot: string,
	description: string,
): Map<string, XcodeOutput> {
	const manifest = JSON.parse(
		readFileSync(join(mirror, description, "manifest.json"), "utf8"),
	) as {
		commands: Record<string, XcodeCommand>;
	};
	const prefix = `${buildRoot}/${XCODE_APP}/`;
	const out = new Map<string, XcodeOutput>();
	for (const command of Object.values(manifest.commands)) {
		const text = command.description ?? "";
		const task = text.split(" ")[0] ?? "";
		if (SKIPPED_TASKS.has(task)) continue;
		const input = (command.inputs ?? []).find(
			(i) => i.startsWith(`${buildRoot}/`) && !i.includes("/macos/build/"),
		);
		const entry = {
			task,
			target: commandTarget(text),
			input: input ? input.slice(buildRoot.length + 1) : null,
		};
		for (const raw of command.outputs ?? []) {
			const rel = bundleRel(raw, prefix, task);
			if (rel && !out.has(rel)) out.set(rel, entry);
		}
	}
	return out;
}

/** The nearest Xcode output at or above `path`. */
function xcodeOwner(
	outputs: Map<string, XcodeOutput>,
	path: string,
): XcodeOutput | null {
	for (
		let p = path;
		p.length > 0;
		p = p.slice(0, Math.max(0, p.lastIndexOf("/")))
	) {
		const hit = outputs.get(p);
		if (
			hit &&
			!(
				hit.task === "CodeSign" &&
				p !== path &&
				!path.includes("_CodeSignature")
			)
		)
			return hit;
		if (!p.includes("/")) break;
	}
	return null;
}

// ---------------------------------------------------------------------------
// Bundle-resource phases

interface PhaseDestination {
	phase: string;
	destination: string;
}

/** Each `$APP_PATH/Contents/...` path a phase script copies or writes to. */
function phaseDestinations(): PhaseDestination[] {
	const out: PhaseDestination[] = [];
	const dir = join(REPO_ROOT, PHASES_DIR);
	for (const name of readdirSync(dir)
		.filter((n) => n.endsWith(".sh"))
		.sort()) {
		const text = readFileSync(join(dir, name), "utf8");
		for (const match of text.matchAll(/"\$APP_PATH\/(Contents\/[^"$*]+)/g)) {
			const destination = (match[1] as string).replace(/\/$/, "");
			out.push({ phase: `${PHASES_DIR}/${name}`, destination });
		}
	}
	return out;
}

/** The phase destination nearest above `path`. */
function phaseOwner(
	phases: PhaseDestination[],
	path: string,
): PhaseDestination | null {
	const covering = phases.filter(
		(e) => path === e.destination || path.startsWith(`${e.destination}/`),
	);
	covering.sort((x, y) => y.destination.length - x.destination.length);
	return covering[0] ?? null;
}

interface PathContext {
	mirror: string;
	xcode: Map<string, XcodeOutput>;
	phases: PhaseDestination[];
	macho: Set<string>;
}

function xcodeProducer(ctx: PathContext, file: CaptureFile): Producer | null {
	const owner = xcodeOwner(ctx.xcode, file.path);
	if (owner)
		return {
			producer: `xcode:${owner.target}:${owner.task}`,
			producer_input: owner.input,
			evidence: "executed",
		};
	if (file.type === "dir")
		return {
			producer: "xcode:bundle-structure",
			producer_input: null,
			evidence: "executed",
		};
	return null;
}

/** What wrote a path after the Xcode product was copied into place: a bundle phase, else signing. */
function laterProducer(ctx: PathContext, file: CaptureFile): Producer | null {
	const phase = phaseOwner(ctx.phases, file.path);
	if (phase)
		return {
			producer: `bundle-phase:${phase.phase}`,
			producer_input: null,
			evidence: "source-inspected",
		};
	if (
		file.path.includes("/_CodeSignature/") ||
		file.path.endsWith("/_CodeSignature") ||
		ctx.macho.has(file.path)
	) {
		return {
			producer: `sign:${SIGN_SCRIPT}`,
			producer_input: null,
			evidence: "source-inspected",
		};
	}
	if (file.type === "dir")
		return {
			producer: "bundle-phase:directory",
			producer_input: null,
			evidence: "source-inspected",
		};
	return null;
}

interface Produced {
	final: Producer | null;
	earlier: Producer | null;
	changedAfterXcode: boolean | null;
}

function producersOf(ctx: PathContext, file: CaptureFile): Produced {
	const built = join(ctx.mirror, XCODE_APP, file.path);
	if (!existsSync(built))
		return {
			final: laterProducer(ctx, file),
			earlier: null,
			changedAfterXcode: null,
		};
	const xcode = xcodeProducer(ctx, file);
	const changed =
		file.type === "file" ? sha256(readFileSync(built)) !== file.sha256 : false;
	if (!changed && xcode)
		return { final: xcode, earlier: null, changedAfterXcode: false };
	return {
		final: laterProducer(ctx, file),
		earlier: xcode,
		changedAfterXcode: changed,
	};
}

// ---------------------------------------------------------------------------
// Origins

interface SourceRow {
	root: string;
	path: string;
	origin: string;
	units: string[];
}

function targetOrigins(sources: SourceRow[]): Map<string, string> {
	const out = new Map<string, string>();
	for (const row of sources) {
		if (row.root !== "mirror") continue;
		for (const unit of row.units) {
			const target = /^xcode:([A-Za-z]+):/.exec(unit)?.[1];
			if (!target) continue;
			if (row.origin !== "inherited") out.set(target, "patched");
			else if (!out.has(target)) out.set(target, "inherited");
		}
	}
	return out;
}

function originOf(
	producer: Producer | null,
	file: CaptureFile,
	byPath: Map<string, SourceRow>,
	byTarget: Map<string, string>,
	earlier: Producer | null,
): { origin: string; origin_basis: string } {
	if (!producer) return { origin: "unattributed", origin_basis: "no producer" };
	if (
		file.path.startsWith("Contents/Frameworks/Sparkle.framework") &&
		!producer.producer.startsWith("bundle-phase:")
	) {
		return {
			origin: "inherited",
			origin_basis: "Sparkle Swift package, also used upstream",
		};
	}
	if (producer.producer.startsWith("bundle-phase:"))
		return { origin: "yen-owned", origin_basis: "yen bundle-resource phase" };
	const built = producer.producer.startsWith("sign:") ? earlier : producer;
	if (!built) return { origin: "yen-owned", origin_basis: "yen signing" };
	const source = built.producer_input
		? byPath.get(built.producer_input)
		: undefined;
	if (source)
		return { origin: source.origin, origin_basis: `source ${source.path}` };
	if (built.producer_input?.startsWith("zig-out/")) {
		return {
			origin: "patched",
			origin_basis: "engine build output from branded sources",
		};
	}
	const target = /^xcode:([A-Za-z]+):/.exec(built.producer)?.[1] ?? "YEN";
	return {
		origin: byTarget.get(target) ?? "inherited",
		origin_basis: `${target} target sources`,
	};
}

function pathRows(
	mirror: string,
	files: CaptureFile[],
	capture: Capture,
	sources: SourceRow[],
): Row[] {
	const graph = readXcodeGraph(mirror);
	const ctx: PathContext = {
		mirror,
		xcode: xcodeOutputs(mirror, graph.buildRoot, graph.buildDescription),
		phases: phaseDestinations(),
		macho: new Set(capture.app.macho.map((m) => m.path)),
	};
	const byPath = new Map(
		sources.filter((r) => r.root === "mirror").map((r) => [r.path, r]),
	);
	const byTarget = targetOrigins(sources);
	const archs = new Map(capture.app.macho.map((m) => [m.path, m.archs]));
	const gated = arm64GatedPaths();
	return files.map((file) => {
		const produced = producersOf(ctx, file);
		const machoArchs = archs.get(file.path) ?? null;
		return {
			id: rowId("BND", file.path),
			owner: OWNER,
			evidence: produced.final?.evidence ?? "executed",
			path: file.path,
			type: file.type,
			sha256: file.sha256 ?? null,
			producer: produced.final?.producer ?? null,
			producer_input: produced.final?.producer_input ?? null,
			earlier_producer: produced.earlier?.producer ?? null,
			changed_after_xcode: produced.changedAfterXcode,
			...originOf(produced.final, file, byPath, byTarget, produced.earlier),
			archs: machoArchs,
			arm64_only_gate: machoArchs ? gated.has(file.path) : null,
		};
	});
}

/** Bundle paths the release gate checks with assert_arm64_only_binary (05-detect-failures.sh). */
function arm64GatedPaths(): Set<string> {
	const text = readFileSync(join(REPO_ROOT, ARM64_GATE), "utf8");
	const list = /REQUIRED_APP_BINS=\(([\s\S]*?)\)/.exec(text)?.[1];
	if (!list) throw new Error(`${ARM64_GATE} no longer sets REQUIRED_APP_BINS`);
	return new Set(
		[...list.matchAll(/"([^"]+)"/g)].map(
			(m) => `Contents/Resources/bin/${m[1]}`,
		),
	);
}

// ---------------------------------------------------------------------------
// Info.plist keys and entitlements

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

function upstreamFile(
	work: string,
	archive: string,
	commit: string,
	path: string,
): string {
	const dir = freshDir(work, "upstream-file");
	const member = `ghostty-${commit}/${path}`;
	mustRun("tar", ["-xzf", archive, "-C", dir, member]);
	return join(dir, member);
}

function valueDigest(value: unknown): string | null {
	return value === undefined ? null : sha256(canonicalLine(value));
}

/** Keys PlistBuddy sets in a bundle-resource phase after Xcode wrote the plist. */
function phasePlistKeys(): Map<string, string> {
	const out = new Map<string, string>();
	const dir = join(REPO_ROOT, PHASES_DIR);
	for (const name of readdirSync(dir).filter((n) => n.endsWith(".sh"))) {
		const text = readFileSync(join(dir, name), "utf8");
		for (const m of text.matchAll(/PlistBuddy -c "Set :([A-Za-z]+) /g))
			out.set(m[1] as string, `${PHASES_DIR}/${name}`);
	}
	return out;
}

interface KeyInputs {
	final: Record<string, unknown>;
	built: Record<string, unknown>;
	source: Record<string, unknown>;
	upstream: Record<string, unknown>;
	sourcePath: string;
	upstreamPath: string;
	mechanisms: string[];
	phaseKeys: Map<string, string>;
	/** Xcode project text, for keys Xcode writes from build settings; empty for entitlements. */
	project: {
		path: string;
		text: string;
		upstreamText: string;
		mechanisms: string[];
	} | null;
}

/** Keys Xcode adds to every app from the toolchain and SDK, whatever the project says. */
const TOOLCHAIN_KEY =
	/^(DT[A-Za-z]+|BuildMachineOSBuild|CFBundleSupportedPlatforms|CFBundleInfoDictionaryVersion|CFBundlePackageType|CFBundleDevelopmentRegion)$/;
const KEY_SETTINGS: Record<string, string> = {
	CFBundleExecutable: "PRODUCT_NAME",
	// The asset catalog compiler writes these from its own settings.
	CFBundleIconFile: "ASSETCATALOG_COMPILER_APPICON_NAME",
	CFBundleIconName: "ASSETCATALOG_COMPILER_APPICON_NAME",
	NSAccentColorName: "ASSETCATALOG_COMPILER_GLOBAL_ACCENT_COLOR_NAME",
	CFBundleIdentifier: "PRODUCT_BUNDLE_IDENTIFIER",
	CFBundleName: "PRODUCT_NAME",
	CFBundleShortVersionString: "MARKETING_VERSION",
	CFBundleVersion: "CURRENT_PROJECT_VERSION",
};

function settingValues(text: string, setting: string): string {
	const values = new Set<string>();
	for (const m of text.matchAll(new RegExp(`\\s${setting} = (.*?);\\n`, "g")))
		values.add(m[1] as string);
	return [...values].sort().join("\n");
}

interface KeyOrigin {
	origin: string;
	defined_in: string | null;
}

function keyOrigin(key: string, k: KeyInputs): KeyOrigin {
	if (!(key in k.final)) return { origin: "removed", defined_in: null };
	if (key in k.source) {
		if (!(key in k.upstream))
			return { origin: "yen-owned", defined_in: k.sourcePath };
		const same = valueDigest(k.source[key]) === valueDigest(k.upstream[key]);
		return { origin: same ? "inherited" : "patched", defined_in: k.sourcePath };
	}
	if (TOOLCHAIN_KEY.test(key))
		return { origin: "inherited", defined_in: "xcode-toolchain" };
	if (!k.project) return { origin: "unattributed", defined_in: null };
	const setting = KEY_SETTINGS[key] ?? `INFOPLIST_KEY_${key}`;
	const ours = settingValues(k.project.text, setting);
	if (ours === "") return { origin: "unattributed", defined_in: null };
	const theirs = settingValues(k.project.upstreamText, setting);
	const origin =
		theirs === "" ? "yen-owned" : theirs === ours ? "inherited" : "patched";
	return { origin, defined_in: `${k.project.path} ${setting}` };
}

function keyProducer(key: string, k: KeyInputs): string | null {
	if (!(key in k.final)) return null;
	if (valueDigest(k.final[key]) !== valueDigest(k.built[key])) {
		const phase = k.phaseKeys.get(key);
		return phase ? `bundle-phase:${phase}` : null;
	}
	return key in k.source
		? `source:${k.sourcePath}`
		: "xcode:YEN:ProcessInfoPlistFile";
}

function plistRows(k: KeyInputs, prefix: string, changes: ChangeRow[]): Row[] {
	const keys = [
		...new Set([...Object.keys(k.final), ...Object.keys(k.upstream)]),
	].sort();
	return keys.map((key) => {
		const origin = keyOrigin(key, k);
		return {
			id: rowId(prefix, key),
			owner: OWNER,
			evidence: origin.defined_in?.includes(" ")
				? "source-inspected"
				: "executed",
			key,
			value_sha256: valueDigest(k.final[key]),
			upstream_value_sha256: valueDigest(k.upstream[key]),
			upstream_path: key in k.upstream ? k.upstreamPath : null,
			...origin,
			producer: keyProducer(key, k),
			mechanisms:
				origin.origin === "inherited"
					? []
					: keyMechanisms(key, k, origin, changes),
		};
	});
}

interface ChangeRow {
	key: string;
	kind: string;
	command?: string;
}

/** Inline edits that name the key or its build setting, else every mechanism of the defining file. */
function keyMechanisms(
	key: string,
	k: KeyInputs,
	origin: KeyOrigin,
	changes: ChangeRow[],
): string[] {
	const setting = origin.defined_in?.split(" ")[1];
	const names = [`"${key}"`, ...(setting ? [setting] : [])];
	const named = changes
		.filter(
			(c) =>
				c.kind === "inline-edit" &&
				names.some((n) => (c.command ?? "").includes(n)),
		)
		.map((c) => c.key);
	const phase = k.phaseKeys.get(key);
	if (phase) named.push(`bundle-phase:${phase}`);
	if (named.length > 0) return [...new Set(named)].sort();
	return setting && k.project ? k.project.mechanisms : k.mechanisms;
}

type FullSourceRow = SourceRow & {
	upstream_path: string;
	mechanisms: string[];
};

function sourceRowFor(sources: FullSourceRow[], unit: string): FullSourceRow {
	const row = sources.find(
		(r) => r.root === "mirror" && r.units.includes(unit),
	);
	if (!row) throw new Error(`no source row carries ${unit}`);
	return row;
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const mirror =
		argValue("--mirror") ?? join(REPO_ROOT, "yen-terminal/ghostty");
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as Reference;
	const capture = JSON.parse(
		readFileSync(join(REPO_ROOT, CAPTURE), "utf8"),
	) as Capture;
	const files = readJsonl<CaptureFile>(CAPTURE_FILES);
	const sources = readJsonl<
		SourceRow & { upstream_path: string; mechanisms: string[] }
	>(SOURCES);
	requireReleaseBuild(mirror, files);
	const archive = engineArchive(work, reference);
	const paths = pathRows(mirror, files, capture, sources);

	const changes = readJsonl<ChangeRow>("rebuild/rows/change-inputs.jsonl");
	const infoSource = sourceRowFor(sources, "xcode:YEN:info-plist");
	const project = sources.find(
		(r) =>
			r.root === "mirror" && r.path === "macos/YEN.xcodeproj/project.pbxproj",
	);
	if (!project) throw new Error("no source row for the Xcode project");
	const plist = plistRows(
		{
			final: capture.app.info_plist,
			built: plistJson(join(mirror, XCODE_APP, "Contents/Info.plist")),
			source: plistJson(join(mirror, infoSource.path)),
			upstream: plistJson(
				upstreamFile(
					work,
					archive,
					reference.engine.commit,
					infoSource.upstream_path,
				),
			),
			sourcePath: infoSource.path,
			upstreamPath: infoSource.upstream_path,
			mechanisms: infoSource.mechanisms,
			phaseKeys: phasePlistKeys(),
			project: {
				path: project.path,
				text: readFileSync(join(mirror, project.path), "utf8"),
				upstreamText: readFileSync(
					upstreamFile(
						work,
						archive,
						reference.engine.commit,
						project.upstream_path,
					),
					"utf8",
				),
				mechanisms: project.mechanisms,
			},
		},
		"PLK",
		changes,
	);

	const signing = signingEntitlements(sources);
	const entitlements = plistRows(
		{
			final: capture.app.entitlements,
			built: plistJson(join(mirror, signing.path)),
			source: plistJson(join(mirror, signing.path)),
			upstream: plistJson(
				upstreamFile(
					work,
					archive,
					reference.engine.commit,
					signing.upstream_path,
				),
			),
			sourcePath: signing.path,
			upstreamPath: signing.upstream_path,
			mechanisms: signing.mechanisms,
			phaseKeys: new Map(),
			project: null,
		},
		"ENT",
		changes,
	);
	for (const row of entitlements)
		if (row.producer) row.producer = `sign:${SIGN_SCRIPT}`;

	const written: [string, string][] = [
		[PATHS, canonicalJsonl(paths)],
		[PLIST, canonicalJsonl(plist)],
		[ENTITLEMENTS, canonicalJsonl(entitlements)],
	];
	for (const [path, text] of written) writeChecked(path, text);
	const unattributed = paths.filter((r) => r.producer === null).length;
	const mixed = paths.filter(
		(r) => Array.isArray(r.archs) && (r.archs as string[]).length > 1,
	).length;
	// The digest of each set, so tests/191 fails on a row edited by hand.
	writeChecked(
		SUMMARY,
		canonicalJson({
			evidence: "executed",
			script: "scripts/rebuild/06-bundle-inventory.ts",
			reference: { app_commit: reference.app.commit },
			counts: {
				paths_by_origin: tally(paths, (r) => String(r.origin)),
				paths_by_evidence: tally(paths, (r) => String(r.evidence)),
				info_plist_keys: plist.length,
				entitlements: entitlements.length,
				multi_arch_binaries: mixed,
				unattributed_paths: unattributed,
			},
			sets: Object.fromEntries(
				written.map(([path, text]) => [path, sha256(text)]),
			),
		}),
	);
	console.log(
		`RAN|bundle-inventory|paths=${paths.length} info_plist_keys=${plist.length} entitlements=${entitlements.length} unattributed_paths=${unattributed} multi_arch_binaries=${mixed}`,
	);
}

function tally(rows: Row[], key: (row: Row) => string): Record<string, number> {
	const out: Record<string, number> = {};
	for (const row of rows) out[key(row)] = (out[key(row)] ?? 0) + 1;
	return out;
}

/** The entitlements file finalize signs with (`ENTITLEMENTS_PATH` in 01-preflight.sh). */
function signingEntitlements(
	sources: SourceRow[],
): SourceRow & { upstream_path: string; mechanisms: string[] } {
	const text = readFileSync(
		join(REPO_ROOT, "scripts/lib/finalize-build-phases/01-preflight.sh"),
		"utf8",
	);
	const name =
		/ENTITLEMENTS_PATH="[^"]*\/macos\/([A-Za-z]+\.entitlements)"/.exec(
			text,
		)?.[1];
	if (!name)
		throw new Error(
			"01-preflight.sh no longer names ENTITLEMENTS_PATH under macos/",
		);
	const row = sources.find(
		(r) => r.root === "mirror" && r.path === `macos/${name}`,
	);
	if (!row) throw new Error(`no source row for macos/${name}`);
	return row as SourceRow & { upstream_path: string; mechanisms: string[] };
}

main();
