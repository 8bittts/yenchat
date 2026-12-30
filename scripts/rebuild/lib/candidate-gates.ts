// What the release gates say about the candidate, and the offline check of
// the record (`_docs/16-rebuild.md` → Candidate root → Candidate gates).
//
// `08-candidate-gates.ts --run` observes; this file judges. A result is never
// stored: each row's result is derived here from the observed runs, the
// authored properties and the expected reasons of the controls.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type PrivacyContext,
	privacyFindings,
	type Row,
	sha256,
} from "../../lib/rebuild-data";
import { PACK_RECORD, type PackRecord, packFindings } from "./candidate-builds";
import {
	CONTROLS,
	type Control,
	controlsOf,
	MEASURED_CLASSES,
} from "./candidate-gates-controls";
import { GATES, type Gate, type GateRun } from "./candidate-gates-run";
import { type StripRecord, stripFindings } from "./candidate-gates-strip";
import { CANDIDATE_RECORD } from "./candidate-root-build";
import type { CandidateRecord } from "./candidate-root-check";
import { hostInputs } from "./host-inputs";

export const RECORD_PATH = "rebuild/build/gates/candidate-gates.json";
export const ROWS_PATH = "rebuild/rows/candidate-gates.jsonl";
const OWNER = "_docs/16-rebuild.md";

/** The candidate archive the gates judge: its digest, its bundle's, and the host inputs it was built from. */
export interface CandidateArchive {
	sha256: string;
	manifest_sha256: string;
	host_inputs: string;
	/** The version of the released library in a candidate without the engine. */
	library?: string;
}

/**
 * The archive the gates judge, from the generated records at `root`: the tar
 * that `86 --pack` recorded, proven to be of the receipt's commit, host
 * inputs and bundle. A missing record or any disagreement throws.
 */
export function candidateArchive(root: string): CandidateArchive {
	const read = <T>(path: string): T => {
		const full = join(root, path);
		if (!existsSync(full))
			throw new Error(`${path} is missing; run 86-candidate-root.ts --pack`);
		return JSON.parse(readFileSync(full, "utf8")) as T;
	};
	const pack = read<PackRecord>(PACK_RECORD);
	const receipt = read<CandidateRecord>(CANDIDATE_RECORD);
	const problems = packFindings(pack, receipt);
	if (problems.length > 0) throw new Error(problems.join("; "));
	return {
		sha256: pack.tar_sha256,
		manifest_sha256: pack.manifest_sha256,
		host_inputs: pack.host_inputs,
		...(receipt.library ? { library: receipt.library.version } : {}),
	};
}

/** What a gates record names of the archive it judged. */
export function namedArchive({
	host_inputs: _inputs,
	...named
}: CandidateArchive): GatesRecord["archive"] {
	return named;
}

/** The changes that a record must hold, for the engine or the library its archive names. */
const controlsIn = (record: GatesRecord): Control[] =>
	controlsOf(record.archive.library !== undefined);

export interface ControlRun {
	id: string;
	/** Every gate that ran on the change. */
	ran: string[];
	/** The reasons of each gate that failed. */
	failed: Record<string, string[]>;
	/** True when the changed folder equals the unchanged one again. */
	restored: boolean;
	/** For a measured control: the reasons measured from the file as built. */
	expected?: Record<string, string[]>;
}

export interface GatesRecord {
	evidence: "executed";
	archive: Omit<CandidateArchive, "host_inputs">;
	/** The host inputs the candidate's own text file names. */
	host_inputs: string;
	/** The digest of each file a verdict depends on. */
	sources: Record<string, string>;
	/** What the release's strip did to the copy the gates judge; an older record has none. */
	strip?: StripRecord | undefined;
	/** Each gate's run on the unchanged candidate, as a release strips it, and on the inputs. */
	unchanged: Record<string, GateRun>;
	controls: ControlRun[];
	/** What the sandbox refused before the first gate ran. */
	sandbox: {
		exec_refused: boolean;
		script_refused: boolean;
		write_refused: boolean;
	};
	launch_services: { unregistered: number; remaining: number };
}

// -------------------------------------------------------------- properties

export interface Property {
	id: string;
	/** The gates that judge it; none when no gate does. */
	gates: string[];
	controls: string[];
	gaps: string[];
	/** True when only a bundle signed with the release identity can show it. */
	signed: boolean;
	detail: string;
	/** The detail for a candidate without the engine, where it differs. */
	library?: string;
}

const judged = (
	id: string,
	gates: string[],
	controls: string[],
	detail: string,
	gaps: string[] = [],
	library?: string,
): Property => ({
	...{ id, gates, controls, gaps, signed: false, detail },
	...(library ? { library } : {}),
});

const signed = (id: string, detail: string): Property => ({
	id,
	gates: ["signature"],
	controls: [],
	gaps: [],
	signed: true,
	detail,
});

export const PROPERTIES: Property[] = [
	judged(
		"macos-floor",
		["macos-floor"],
		["raised-plist-floor", "raised-binary-floor"],
		"The app's property list and YEN's executables require macOS 27.0.",
	),
	judged(
		"architecture",
		["bundle-arch"],
		["undeclared-architecture"],
		"Every Mach-O file is arm64-only, except Sparkle's five.",
	),
	judged(
		"bundle-identifiers",
		["bundle-identifiers"],
		["other-app-identifier", "other-nested-identifier"],
		"The app and the Sparkle bundles inside it have their own identifiers.",
	),
	judged(
		"notices",
		["bundled-notices", "source-notices", "notice-pins"],
		[
			"missing-notice",
			"notice-other-pin",
			"source-missing-notice",
			"source-notice-other-pin",
		],
		"Every tracked notice is in the app byte for byte, every baseline has one, and the component notice names the current pins. A vendored tool's notice names no version, so no gate can tell one of another version.",
	),
	judged(
		"engine-attribution",
		["bundled-notices"],
		["engine-attribution"],
		"The engine's MIT notice with its copyright line is in the app byte for byte.",
	),
	judged(
		"fingerprints",
		["fingerprints"],
		[
			"name-in-cli",
			"name-in-path",
			"name-in-text",
			"name-in-binary",
			"name-in-symbols",
			"path-in-binary",
		],
		"The scan reads the candidate's paths, every file of it, and the symbol tables of YEN's own executables.",
	),
	judged(
		"dependency-identifiers",
		["fingerprints"],
		["unapproved-identifier", "name-in-binary"],
		"Every dependency identifier the scan finds has a rule in the existing allowlist, scoped to its file and category.",
	),
	judged(
		"user-facing-branding",
		["fingerprints"],
		["name-in-cli", "name-in-path", "name-in-text", "name-in-allowed-text"],
		"No path, catalog or line of the bundled shell CLI holds the upstream name. Another file that is not Mach-O holds it only as the exact text of its allowance, or as a tracked notice.",
	),
	judged(
		"paths",
		["fingerprints", "path-names"],
		[
			"path-in-binary",
			"home-path-in-binary",
			"unstripped-app",
			"debug-symbols",
			"composed-name",
		],
		"No Mach-O section outside the app executable holds a compiler cache path, and YEN's own executables hold no home folder path and no absolute path in a symbol table. The upstream build of yazi holds its builder's home folder, and the scan does not look for one there. No path name is composed, so the HFS+ release image stores the names that the signature seals.",
	),
	judged(
		"secret-values",
		["plist-urls", "bundle-credentials"],
		["credential-in-plist", "credential-in-text"],
		"No file of the app holds a value with one of five credential shapes. The gate knows shapes, not the values of real secrets.",
	),
	judged(
		"helper-inventory",
		["vendor-audit", "bin-inventory"],
		["missing-tool", "undeclared-tool", "undeclared-macho"],
		"The listed tools are in Resources/bin, and a list names every Mach-O file of the app.",
	),
	judged(
		"linked-engines",
		["linked-engines"],
		["second-engine", "undeclared-tool", "undeclared-macho"],
		"The app executable and zmx hold one terminal engine each, and no other Mach-O file holds one.",
	),
	judged(
		"shell-cli",
		["bundled-cli", "required-resources", "fingerprints"],
		["missing-cli", "name-in-cli"],
		"The bundled shell CLI is present and executable, and the scan reads it. No command of it runs here.",
	),
	judged(
		"required-resources",
		["required-resources"],
		["missing-resource"],
		"Every listed resource path is present.",
	),
	judged(
		"vendor-missing-input",
		["vendor-audit", "vendored-inputs", "engine-artifact"],
		["missing-tool", "input-missing", "engine-missing"],
		"A missing tool fails in the app and in the inputs, and a missing engine file fails before the build.",
	),
	judged(
		"vendor-bad-hash",
		["vendor-audit", "vendored-inputs", "engine-artifact"],
		[
			"changed-tool",
			"changed-sparkle",
			"input-bad-hash",
			"engine-changed-header",
			"engine-changed-symbol",
		],
		"One changed byte of a tool fails in the app and in the inputs, one of a Sparkle executable fails in the app, and one of the engine header fails before the build. The engine library may hold other bytes, because each build of one source does, but one renamed symbol fails.",
		[],
		"One changed byte of a tool fails in the app and in the inputs, one of a Sparkle executable fails in the app, and one of the released terminal library or its headers fails before the build.",
	),
	judged(
		"vendor-undeclared",
		["vendor-audit", "vendored-inputs", "engine-artifact"],
		["undeclared-macho", "input-undeclared", "engine-undeclared"],
		"A binary that is not declared fails in the app, in the inputs and in the engine artifact.",
	),
	signed(
		"entitlements",
		"finalize-build.sh applies YEN.entitlements when it signs; the ad hoc candidate also holds get-task-allow and disable-library-validation.",
	),
	signed(
		"nested-signatures",
		"finalize-build.sh signs each nested file with the release identity; the candidate's are ad hoc.",
	),
	signed(
		"hardened-runtime",
		"The flag is set on the ad hoc signature, and the release signature is made later.",
	),
	signed(
		"notarization",
		"Apple notarizes the signed DMG; the candidate has neither.",
	),
];

/** What the unchanged candidate's ad hoc signature must lack, so no one reads it as the release's. */
export const UNSIGNED_REASON = "No timestamp on signature";

// ------------------------------------------------------------- not run here

export interface Skipped {
	id: string;
	file: string;
	part: string;
	why: string;
}

const DETECT = "scripts/05-detect-failures.sh";
const skip = (
	id: string,
	file: string,
	part: string,
	why: string,
): Skipped => ({
	id,
	file,
	part,
	why,
});

export const SKIPPED: Skipped[] = [
	skip(
		"01",
		"scripts/01-verify-release-target.sh",
		"all",
		"It asks GitHub about the release repository and reads no app.",
	),
	skip(
		"02",
		"scripts/02-sync-versions.sh",
		"all",
		"It writes version files in the checkout.",
	),
	skip(
		"03",
		"scripts/03-verify-components.sh",
		"all but the notice check",
		"It reads sources and runs test suites, and reads no app; its notice function runs here on the inputs.",
	),
	skip(
		"04",
		"scripts/04-verify-branding.sh",
		"all",
		"It reads the generated tree and the sources, and reads no app.",
	),
	skip(
		"05-executes",
		DETECT,
		"+version, +help, +show-config, +crash-report, +boo, copy-on-select, yazi --version, yen init and yen help",
		"Each executes a file of the app.",
	),
	skip(
		"05-release-files",
		DETECT,
		"DMG, checksum, version.sig, appcast, Gatekeeper and staple checks",
		"Each needs the release's own files.",
	),
	skip(
		"05-resources",
		DETECT,
		"file browser, shell integration, theme, App Intents and privacy text checks",
		"They judge no property of this list, and the release runs them on the signed app.",
	),
	skip(
		"05-sparkle-keys",
		DETECT,
		"SUEnableInstallerLauncherService, SUFeedURL, SUPublicEDKey, SUEnableAutomaticChecks and SUAllowsAutomaticUpdates checks",
		"The candidate root is given no Sparkle key.",
	),
	skip(
		"06",
		"scripts/06-verify-download-links.sh",
		"all",
		"It reads the website's sources.",
	),
	skip(
		"07",
		"scripts/07-stage-release.sh",
		"all",
		"It stages release files in git.",
	),
	skip(
		"10",
		"scripts/10-update-ghostty.sh",
		"all",
		"It updates the vendored engine.",
	),
	skip(
		"11",
		"scripts/11-sync-vendor-audit.sh",
		"all",
		"It writes the vendor audit document.",
	),
	skip(
		"13-dmg",
		"scripts/13-scan-artifact-fingerprints.sh",
		"--dmg",
		"The candidate has no DMG.",
	),
	skip(
		"sign",
		"scripts/lib/finalize-build-phases/03-sign.sh",
		"all",
		"It signs with the release identity; its entitlement and team checks follow the signing in the same file.",
	),
	skip(
		"vendor",
		"scripts/lib/vendor-binary.sh",
		"the download, archive and output digest checks",
		"They run while a tool is downloaded or built; tests/119 and tests/162 cover them.",
	),
];

/** Release scripts 01 to 13 that neither run here nor have a stated reason. */
export function unclassifiedScripts(root: string): string[] {
	const known = new Set([
		...GATES.map((g) => g.file),
		...SKIPPED.map((s) => s.file),
	]);
	const scripts = readdirSync(join(root, "scripts")).filter((n) =>
		/^(?:0[1-9]|1[0-3])-.*\.sh$/.test(n),
	);
	if (scripts.length === 0) return ["no release script was found"];
	return scripts.map((n) => `scripts/${n}`).filter((n) => !known.has(n));
}

// ------------------------------------------------------------------- rows

const gateOf = (id: string): Gate => {
	const gate = GATES.find((g) => g.id === id);
	if (!gate) throw new Error(`no gate ${id}`);
	return gate;
};

const named = (ids: string[]): string[] =>
	[...ids].sort().map((id) => `${gateOf(id).file}: ${gateOf(id).unit}`);

const same = (a: unknown, b: unknown): boolean =>
	canonicalJson(a) === canonicalJson(b);

/**
 * The reasons a control's run must give: the authored ones, or for a measured
 * control the ones its run measured from the file as built. A measurement must
 * name only that file and the measured classes, once each, sorted, with a
 * positive count and the build path first; anything else gives none.
 */
function expectedOf(
	control: Control,
	run: ControlRun,
): Record<string, string[]> | null {
	if (!control.measured) {
		if (run.expected !== undefined) return null;
		if (control.staticVT && same(run.failed, control.staticVT))
			return control.staticVT;
		return control.expect;
	}
	const lines = run.expected?.fingerprints;
	if (!lines || Object.keys(run.expected ?? {}).length !== 1) return null;
	const kinds = MEASURED_CLASSES.map(([kind]) => kind);
	const parsed = lines.map((l) =>
		/^([^|]+)\|app:(.+)\|count=([1-9]\d*)$/.exec(l),
	);
	const fits =
		parsed.every((m) => m !== null && m[2] === control.measured) &&
		parsed.every((m) => kinds.includes(m?.[1] ?? "")) &&
		new Set(parsed.map((m) => m?.[1])).size === lines.length &&
		same(lines, [...lines].sort()) &&
		parsed.some((m) => m?.[1] === "build-path:symbol_table");
	return fits ? { fingerprints: lines } : null;
}

/** True when a control's gates, and no other, gave exactly the expected reasons. */
export function heldAs(control: Control, run: ControlRun | undefined): boolean {
	if (run === undefined) return false;
	const expected = expectedOf(control, run);
	return expected !== null && same(run.failed, expected);
}

/** What a run gave and its control does not expect, and what it expects and the run did not give. */
export function reasonDifferences(control: Control, run: ControlRun): string[] {
	const expected = expectedOf(control, run);
	if (expected === null) return ["the run holds no valid measurement"];
	const ids = new Set([...Object.keys(expected), ...Object.keys(run.failed)]);
	return [...ids].sort().flatMap((id) => {
		const want = expected[id] ?? [];
		const gave = run.failed[id] ?? [];
		return [
			...gave.filter((l) => !want.includes(l)).map((l) => `${id} gave: ${l}`),
			...want
				.filter((l) => !gave.includes(l))
				.map((l) => `${id} did not give: ${l}`),
		];
	});
}

export function propertyResult(p: Property, record: GatesRecord): string {
	if (p.signed) return "needs-signed-build";
	if (p.gates.length === 0) return "not-judged";
	const runs = new Map(record.controls.map((r) => [r.id, r]));
	const controls = controlsIn(record);
	const holds =
		p.controls.length > 0 &&
		p.gates.every((g) => record.unchanged[g]?.passed === true) &&
		p.controls.every((id) => {
			const control = controls.find((c) => c.id === id);
			return control !== undefined && heldAs(control, runs.get(id));
		});
	return holds ? "pass" : "fail";
}

function row(kind: string, id: string, fields: Row): Row {
	return {
		id: `CGT-${kind}.${id}`,
		owner: OWNER,
		evidence: "executed",
		kind,
		...fields,
	};
}

const EVIDENCE: Record<string, string> = {
	"not-judged": "source-inspected",
	"needs-signed-build": "unverified",
};

function propertyRow(p: Property, record: GatesRecord): Row {
	const result = propertyResult(p, record);
	return {
		...row("property", p.id, {
			gates: named(p.gates),
			reads_candidate: p.gates.length > 0 ? "yes" : "no",
			result,
			controls: [...p.controls].sort(),
			gaps: [...p.gaps].sort(),
			detail: (record.archive.library && p.library) || p.detail,
		}),
		evidence: EVIDENCE[result] ?? "executed",
	};
}

function controlRow(c: Control, record: GatesRecord): Row {
	const run = record.controls.find((r) => r.id === c.id);
	const failed = Object.keys(run?.failed ?? {}).sort();
	return row(c.kind, c.id, {
		gates: named(failed),
		reads_candidate: c.subject === "bundle" ? "yes" : "no",
		result: failed.length > 0 ? "refused" : "passed-unseen",
		controls: [],
		gaps: [],
		detail:
			c.kind === "gap"
				? `${c.change}. ${c.needs}`
				: `${c.change}: ${failed.flatMap((g) => run?.failed[g] ?? []).join("; ")}`,
	});
}

function skippedRow(s: Skipped): Row {
	return {
		...row("skipped", s.id, {
			gates: [`${s.file}: ${s.part}`],
			reads_candidate: "no",
			result: "not-run",
			controls: [],
			gaps: [],
			detail: s.why,
		}),
		evidence: "source-inspected",
	};
}

export function rowsText(record: GatesRecord): string {
	return canonicalJsonl([
		...PROPERTIES.map((p) => propertyRow(p, record)),
		...controlsIn(record).map((c) => controlRow(c, record)),
		...SKIPPED.map(skippedRow),
	]);
}

// ------------------------------------------------------------------ check

/** Every file a verdict depends on: each gate, what it reads, and the code that runs it. */
export function sourceFiles(): string[] {
	const own = ["run", "controls", "lanes", "strip"].map(
		(n) => `candidate-gates-${n}.ts`,
	);
	return [
		...new Set([
			...GATES.flatMap((g) => [g.file, ...g.reads]),
			...own.map((n) => `scripts/rebuild/lib/${n}`),
		]),
	].sort();
}

export function sourceDigests(root: string): Record<string, string> {
	return Object.fromEntries(
		sourceFiles().map((path) => {
			const full = join(root, path);
			return [
				path,
				existsSync(full) ? `sha256:${sha256(readFileSync(full))}` : "missing",
			];
		}),
	);
}

function sourceFindings(record: GatesRecord, root: string): string[] {
	const now = sourceDigests(root);
	const paths = new Set([...Object.keys(now), ...Object.keys(record.sources)]);
	return [...paths].sort().flatMap((path) => {
		if (now[path] === "missing") return [`${path} is missing`];
		return now[path] === record.sources[path]
			? []
			: [`${path} is not the file the record was made with; run again`];
	});
}

function candidateFindings(
	record: GatesRecord,
	inputs: string,
	root: string,
): string[] {
	const out: string[] = [];
	if (record.evidence !== "executed")
		out.push("the record is not of an executed run");
	try {
		const archive = candidateArchive(root);
		if (!same(record.archive, namedArchive(archive)))
			out.push("the record names another candidate archive");
	} catch (error) {
		out.push((error as Error).message);
	}
	if (record.host_inputs !== inputs)
		out.push("the candidate was built from other host inputs than this tree");
	return out;
}

function unchangedFindings(record: GatesRecord): string[] {
	const ids = GATES.map((g) => g.id).sort();
	if (!same(Object.keys(record.unchanged).sort(), ids))
		return ["the unchanged candidate was not judged by exactly the gate list"];
	const out = GATES.filter((g) => g.subject !== "signature").flatMap((g) => {
		const run = record.unchanged[g.id] as GateRun;
		return run.passed && run.issues.length === 0
			? []
			: [`${g.id} refuses the unchanged candidate: ${run.issues.join("; ")}`];
	});
	const signature = record.unchanged.signature as GateRun;
	if (signature.passed || !same(signature.issues, [UNSIGNED_REASON]))
		out.push(
			"the signature gate did not refuse the ad hoc candidate for its missing timestamp alone",
		);
	return out;
}

/** Why the runs of one control or gap are not the one it expects. */
export function controlFindings(
	control: Control,
	runs: ControlRun[],
): string[] {
	const mine = runs.filter((r) => r.id === control.id);
	const run = mine[0];
	if (!run || mine.length !== 1)
		return [`${control.id}: ${mine.length} runs, expected one`];
	const out: string[] = [];
	const gates = GATES.filter((g) => g.subject === control.subject);
	if (!same([...run.ran].sort(), gates.map((g) => g.id).sort()))
		out.push(`${control.id}: not every ${control.subject} gate ran`);
	if (!heldAs(control, run))
		out.push(
			control.kind === "gap"
				? `${control.id}: a gate now sees this gap; make it a control`
				: `${control.id}: the gates did not fail for exactly its reasons`,
		);
	if (!run.restored) out.push(`${control.id}: the change was not undone`);
	return out;
}

/** Faults of the authored tables: a gate, control or gap that no property uses, or a name that does not exist. */
export function tableFindings(
	properties: Property[] = PROPERTIES,
	controls: Control[] = CONTROLS,
): string[] {
	const used = {
		gate: new Set(properties.flatMap((p) => p.gates)),
		control: new Set(properties.flatMap((p) => p.controls)),
		gap: new Set(properties.flatMap((p) => p.gaps)),
	};
	const have = {
		gate: new Set(GATES.map((g) => g.id)),
		control: new Set(
			controls.filter((c) => c.kind === "control").map((c) => c.id),
		),
		gap: new Set(controls.filter((c) => c.kind === "gap").map((c) => c.id)),
	};
	const out = (["gate", "control", "gap"] as const).flatMap((kind) => [
		...[...have[kind]]
			.filter((id) => !used[kind].has(id))
			.map((id) => `no property uses the ${kind} ${id}`),
		...[...used[kind]]
			.filter((id) => !have[kind].has(id))
			.map((id) => `a property names the unknown ${kind} ${id}`),
	]);
	for (const c of controls) {
		const typed = Object.keys(c.expect).length > 0;
		if (c.measured && typed)
			out.push(`${c.id}: a measured control that also types its reasons`);
		else if (c.kind === "control" && !c.measured && !typed)
			out.push(`${c.id}: a control that expects no failure`);
	}
	return out;
}

function runFindings(record: GatesRecord): string[] {
	const out: string[] = [];
	if (!record.sandbox.exec_refused)
		out.push("the sandbox did not refuse to execute a file of the bundle");
	if (!record.sandbox.script_refused)
		out.push("the script rule did not refuse to execute a script");
	if (!record.sandbox.write_refused)
		out.push("the sandbox did not refuse a write outside the scratch folder");
	if (record.launch_services.remaining !== 0)
		out.push("a LaunchServices record of the scratch folder remains");
	return out;
}

/** Every reason the observed record is no evidence for this tree. */
export function judgeRecord(
	record: GatesRecord,
	root: string,
	inputs: string = hostInputs(root).sha256,
): string[] {
	const known = new Set(CONTROLS.map((c) => c.id));
	return [
		...tableFindings(),
		...unclassifiedScripts(root).map((s) => `${s}: no gate and no reason`),
		...candidateFindings(record, inputs, root),
		...sourceFindings(record, root),
		...stripFindings(record.strip, root),
		...unchangedFindings(record),
		...controlsIn(record).flatMap((c) => controlFindings(c, record.controls)),
		...record.controls
			.filter((r) => !known.has(r.id))
			.map((r) => `${r.id}: a run of an unknown control`),
		...runFindings(record),
		...PROPERTIES.filter((p) => propertyResult(p, record) === "fail").map(
			(p) => `property ${p.id} does not hold`,
		),
	];
}

/** The offline check: the committed record and rows against this tree. */
export function checkFindings(
	root: string,
	recordText: string | null,
	rows: string | null,
	privacy: PrivacyContext,
	inputs?: string,
): string[] {
	if (recordText === null) return [`${RECORD_PATH} is missing`];
	const record = JSON.parse(recordText) as GatesRecord;
	const out = judgeRecord(record, root, inputs);
	if (canonicalJson(record) !== recordText)
		out.push(`${RECORD_PATH} is not canonical`);
	if (rows !== rowsText(record)) out.push(`${ROWS_PATH} is stale`);
	for (const f of privacyFindings(recordText, RECORD_PATH, privacy))
		out.push(`${f.where}: ${f.problem}`);
	return out;
}
