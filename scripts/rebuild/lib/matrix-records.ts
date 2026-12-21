// Matrix rows that a record of each build answers, with no test to run
// (`_docs/16-rebuild.md` → Offline rows on both builds). Each judge takes the
// row's contract and looks for it in what was read from the built candidate
// and from the published release; it returns every way the contract fails.
// `RECORD_ROWS` names the rows whose status this judge writes: a row with no
// finding passes and names the records it read, and a row with a finding, or
// with a clause no record answers, stays pending and says why.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJsonl, type Row, readRegistry } from "../../lib/rebuild-data";
import {
	type BundleToolchain,
	plistToolchainKeys,
	readBundleToolchain,
} from "./bundle-toolchain";

interface Entry {
	path: string;
	type: string;
	plist_keys?: Record<string, string>;
	uuids?: string;
}
interface CodeItem {
	path: string;
	entitlements: Record<string, string>;
}
interface ShellRecord {
	shell: { interactive: boolean; login: boolean; yen_precmd_loaded: boolean };
}
/** A guest automation run of the signed candidate: its shells' facts, among them `infocmp -x "$TERM"`. */
interface TerminfoRecord {
	path: string;
	/** The candidate tar the run installed. */
	tar: string;
	values: Record<string, string>;
}
interface GateRow {
	id: string;
	gaps: unknown[];
	result: string;
}

/** What the judges read, so a test can break one fact. */
export interface MatrixRecords {
	bundle: Entry[];
	manifest: { path: string; type: string }[];
	release: { path: string; type: string }[];
	/** The published Info.plist's keys, as the snapshot of the reference holds them. */
	releaseKeys: Record<string, string>;
	signed: CodeItem[];
	releaseSigned: CodeItem[];
	gates: GateRow[];
	shells: { candidate: ShellRecord; release: ShellRecord };
	/** The shipping gate's list of files that may hold a second architecture. */
	archExempt: string[];
	/** The build-toolchain cause, which covers the keys it lists at its values (`lib/bundle-toolchain.ts`). */
	toolchain?: BundleToolchain | null | undefined;
	/** The guest automation runs of the candidate's shells. */
	terminfo: TerminfoRecord[];
	/** The signed candidate tar (`signed.json` → `archive`). */
	signedTar: string;
}

const INFO = "Contents/Info.plist";
const PROBES = "rebuild/guest/probes";
const AUTOMATION = "rebuild/guest/automation";
const AU_CANDIDATE = /^au-shell-candidate-\d+\.json$/;
const PARITY = "rebuild/build/candidate/parity-bundle.json";
const ROOT_RECORD = "rebuild/build/candidate/root.json";
const SIGNED = "rebuild/build/candidate/signed.json";
const RELEASE_FILES = "rebuild/captures/reference-artifact-files.jsonl";
const SNAPSHOT = "rebuild/tracked/bundle-snapshot.json";
const DIFFERENCES = "rebuild/tracked/bundle-differences.json";
const RELEASE_SIGNED = "rebuild/tracked/host-exit-runs.json";
const GATES = "rebuild/rows/candidate-gates.jsonl";
const ARCH_POLICY = "scripts/lib/bundle-arch-policy.sh";

export function readMatrixRecords(root: string): MatrixRecords {
	const text = (p: string) => readFileSync(join(root, p), "utf8");
	const json = <T>(p: string) => JSON.parse(text(p)) as T;
	const lines = <T>(p: string) =>
		text(p)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as T);
	const snapshot = json<{ reference: Entry[] }>(SNAPSHOT);
	const policy = text(ARCH_POLICY);
	const signed = json<{
		archive: { tar_sha256: string };
		items: CodeItem[];
	}>(SIGNED);
	const list = /ARM64_EXEMPT_UNIVERSAL_MACHO=\(\n([\s\S]*?)\n\)/.exec(policy);
	return {
		archExempt: [...(list?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
			(m) => m[1] as string,
		),
		bundle: json<{ entries: Entry[] }>(PARITY).entries,
		gates: lines(GATES),
		manifest: json<{ bundle_manifest: { path: string; type: string }[] }>(
			ROOT_RECORD,
		).bundle_manifest,
		release: lines(RELEASE_FILES),
		releaseKeys:
			snapshot.reference.find((e) => e.path === INFO)?.plist_keys ?? {},
		releaseSigned: json<{ signatures: { reference: CodeItem[] } }>(
			RELEASE_SIGNED,
		).signatures.reference,
		shells: {
			candidate: json(`${PROBES}/cp-shell-on.json`),
			release: json(`${PROBES}/sh-shell-on.json`),
		},
		signed: signed.items,
		signedTar: signed.archive.tar_sha256,
		terminfo: readdirSync(join(root, AUTOMATION))
			.filter((n) => AU_CANDIDATE.test(n))
			.sort()
			.map((n) => {
				const path = `${AUTOMATION}/${n}`;
				const r = json<{
					apps: { candidate: { tar_sha256: string } };
					values: Record<string, string>;
				}>(path);
				return { path, tar: r.apps.candidate.tar_sha256, values: r.values };
			}),
		toolchain: readBundleToolchain(root),
	};
}

/** The guest automation records of the candidate's shells that the terminfo clause reads. */
export const terminfoOf = (r: MatrixRecords): TerminfoRecord[] => r.terminfo;

/** Keys of an earlier YEN that must not come back. */
const REMOVED_KEYS = ["GhosttyBuild", "GhosttyCommit"];
/** Keys whose value names the build. */
const BUILD_KEYS = ["YENCommit"];

function plistFindings(r: MatrixRecords): string[] {
	const keys = r.bundle.find((e) => e.path === INFO)?.plist_keys ?? {};
	const want = Object.entries(r.releaseKeys);
	if (want.length === 0) return ["no key of the release was read"];
	const covered = new Set(
		plistToolchainKeys(r.toolchain, INFO, keys, r.releaseKeys).covered,
	);
	return [
		...want
			.filter(
				([k, v]) => !BUILD_KEYS.includes(k) && keys[k] !== v && !covered.has(k),
			)
			.map(([k]) => `${k} is missing or has another value`),
		...BUILD_KEYS.filter((k) => !(k in keys)).map((k) => `${k} is missing`),
		...REMOVED_KEYS.filter((k) => k in keys).map((k) => `${k} is back`),
		...Object.keys(keys)
			.filter((k) => !(k in r.releaseKeys) && !REMOVED_KEYS.includes(k))
			.map((k) => `${k} is new`),
	];
}

/** The engine's theme collection, the one folder where the candidate holds more than 1.313. */
const ADDED = "Contents/Resources/yen/themes/";

function structureFindings(r: MatrixRecords): string[] {
	const kind = (t: string) => (t === "symlink" ? "link" : t);
	const have = new Map(r.manifest.map((e) => [e.path, kind(e.type)]));
	const want = new Map(r.release.map((e) => [e.path, kind(e.type)]));
	if (want.size === 0) return ["no path of the release was read"];
	return [
		...[...want]
			.filter(([p, t]) => have.get(p) !== t)
			.map(([p]) => `${p} is missing or has another type`),
		...[...have.keys()]
			.filter((p) => !want.has(p) && !p.startsWith(ADDED))
			.map((p) => `${p} is new`),
	];
}

function architectureFindings(r: MatrixRecords): string[] {
	const code = r.bundle.filter((e) => e.type === "macho");
	if (code.length === 0) return ["no code of the candidate was read"];
	const archs = (e: Entry) =>
		(e.uuids ?? "").split(",").map((u) => u.split(":")[0]);
	const more = code.filter((e) => archs(e).join() !== "arm64");
	return [
		...more
			.filter((e) => !archs(e).includes("arm64"))
			.map((e) => `${e.path} has no arm64 code`),
		...more
			.filter((e) => !r.archExempt.includes(e.path))
			.map((e) => `${e.path} is not arm64-only and has no exemption`),
		...r.archExempt
			.filter((p) => !more.some((e) => e.path === p))
			.map((p) => `${p} is exempt and needs no exemption`),
	];
}

const GRANTS = [
	"com.apple.security.automation.apple-events",
	"com.apple.security.device.audio-input",
	"com.apple.security.personal-information.photos-library",
	"com.apple.security.personal-information.speech-recognition",
];

function entitlementFindings(r: MatrixRecords): string[] {
	const of = (items: CodeItem[]) =>
		items.find((i) => i.path === "")?.entitlements ?? {};
	const have = of(r.signed);
	const want = of(r.releaseSigned);
	return [
		...GRANTS.filter((k) => !have[k] || have[k] !== want[k]).map(
			(k) => `${k} is missing or has another value`,
		),
		...Object.keys(have)
			.filter((k) => !GRANTS.includes(k))
			.map((k) => `${k} is new`),
	];
}

function fingerprintFindings(r: MatrixRecords): string[] {
	const row = (id: string) => r.gates.find((g) => g.id === id);
	const scan = row("CGT-property.fingerprints");
	const out: string[] = [];
	if (scan?.result !== "pass" || scan.gaps.length > 0)
		out.push("the scan did not pass on the candidate");
	if (row("CGT-control.name-in-cli")?.result !== "refused")
		out.push("the scan did not refuse the name in the bundled CLI");
	return out;
}

/** The generated shell resource folders, as `IAC-engine-shell-resources` names them. */
export const SHELL_RESOURCES = [
	"terminfo",
	"bash-completion",
	"fish",
	"zsh",
	"vim",
	"nvim",
	"bat",
	"man",
];

function resourceNameFindings(r: MatrixRecords, folder: string): string[] {
	const base = `Contents/Resources/${folder}`;
	const under = (list: { path: string; type: string }[]) =>
		new Map(
			list
				.filter((e) => e.path === base || e.path.startsWith(`${base}/`))
				.map((e) => [e.path, e.type === "symlink" ? "link" : e.type]),
		);
	const have = under(r.manifest);
	const want = under(r.release);
	if (want.size === 0)
		return [`no path of the release was read under ${folder}`];
	return [
		...[...want]
			.filter(([p, t]) => have.get(p) !== t)
			.map(([p]) => `${p} is missing or has another type`),
		...[...have.keys()].filter((p) => !want.has(p)).map((p) => `${p} is new`),
	];
}

/**
 * In each shell of the signed candidate, TERM is xterm-yen and
 * `infocmp -x xterm-yen` exits 0, and with TERMINFO and TERMINFO_DIRS unset it
 * finds no entry, so the entry it read is the one the app's TERMINFO names
 * (`terminfo-unset`, `lib/guest-auto-check.ts`).
 */
function terminfoFindings(r: MatrixRecords): string[] {
	if (r.terminfo.length === 0)
		return ["no guest record of the candidate's terminfo was read"];
	return r.terminfo.flatMap((t) => {
		const out: string[] = [];
		if (t.tar !== r.signedTar)
			out.push(`${t.path}: a run of another candidate tar`);
		const labels = Object.keys(t.values)
			.filter((k) => k.endsWith(".terminfo"))
			.map((k) => k.slice(0, -".terminfo".length))
			.sort();
		if (labels.length === 0) out.push(`${t.path}: no shell ran infocmp`);
		for (const label of labels) {
			const v = (k: string) => t.values[`${label}.${k}`];
			if (v("terminfo") !== "0")
				out.push(
					`${t.path}: ${label}: infocmp -x xterm-yen exited ${v("terminfo")}`,
				);
			if (v("term") !== "xterm-yen")
				out.push(`${t.path}: ${label}: TERM is ${v("term")}, not xterm-yen`);
			if (v("terminfo-unset") !== "not found")
				out.push(
					`${t.path}: ${label}: xterm-yen resolves without the app's TERMINFO`,
				);
		}
		return out;
	});
}

function shellResourceFindings(r: MatrixRecords): string[] {
	return [
		...SHELL_RESOURCES.flatMap((f) => resourceNameFindings(r, f)),
		...terminfoFindings(r),
	];
}

function loginShellFindings(r: MatrixRecords): string[] {
	return Object.entries(r.shells).flatMap(([side, { shell }]) =>
		(["interactive", "login", "yen_precmd_loaded"] as const)
			.filter((k) => shell[k] !== true)
			.map((k) => `the ${side}'s persistent pane: ${k} is not true`),
	);
}

/** The rows a record answers, and the judge of each. */
export const RECORD_JUDGES: Record<string, (r: MatrixRecords) => string[]> = {
	"EPV-artifact-fingerprints": fingerprintFindings,
	"ESS-login-shell-under-zmx": loginShellFindings,
	"IAC-bundle-arm64-only": architectureFindings,
	"IAC-bundle-entitlements": entitlementFindings,
	"IAC-bundle-plist": plistFindings,
	"IAC-bundle-structure": structureFindings,
	"IAC-engine-shell-resources": shellResourceFindings,
};

export function recordFindingsOf(r: MatrixRecords): string[] {
	return Object.entries(RECORD_JUDGES).flatMap(([id, judge]) =>
		judge(r).map((f) => `${id}: ${f}`),
	);
}

/** A row whose status this judge writes: its set, the records its judge reads, and a clause of its contract that no committed record answers. */
export interface RecordRow {
	set: string;
	records: (r: MatrixRecords) => string[];
	waits?: string;
}

const fixed =
	(...paths: string[]) =>
	() =>
		paths;

/**
 * The rows this judge writes. `ESS-login-shell-under-zmx` has a judge here
 * but `13-runtime-capture-rows.ts` writes it; each other generator that
 * writes into these sets has its own disjoint table
 * (`tests/260-matrix-records.test.ts`).
 */
export const RECORD_ROWS: Record<string, RecordRow> = {
	"EPV-artifact-fingerprints": {
		set: "entry-privacy",
		records: fixed(GATES),
		waits:
			"a record that each rule of scripts/lib/fingerprint-allowlist.txt matched a finding of the candidate's scan. The scan counts the findings a rule covers but does not say which rule covered each, and the one control that removes a rule (CGT-control.unapproved-identifier) shows only the rule for bin/ya in use",
	},
	"IAC-bundle-arm64-only": {
		set: "inventory-acceptance",
		records: fixed(PARITY, ARCH_POLICY),
	},
	"IAC-bundle-entitlements": {
		set: "inventory-acceptance",
		records: fixed(SIGNED, RELEASE_SIGNED),
	},
	"IAC-bundle-plist": {
		set: "inventory-acceptance",
		records: fixed(PARITY, SNAPSHOT, DIFFERENCES, ROOT_RECORD),
	},
	"IAC-bundle-structure": {
		set: "inventory-acceptance",
		records: fixed(ROOT_RECORD, RELEASE_FILES),
	},
	"IAC-engine-shell-resources": {
		set: "inventory-acceptance",
		records: (r) => [
			ROOT_RECORD,
			RELEASE_FILES,
			SIGNED,
			...r.terminfo.map((t) => t.path),
		],
	},
};

const JUDGE = "scripts/rebuild/lib/matrix-records.ts";

/** The outcome fields of one written row. */
export function recordOutcome(
	id: string,
	r: MatrixRecords,
): Pick<Row, "status" | "evidence" | "candidate_evidence" | "notes"> {
	const spec = RECORD_ROWS[id];
	const judge = RECORD_JUDGES[id];
	if (!spec || !judge) throw new Error(`${id}: no record judge writes it`);
	const read = spec.records(r).join(", ");
	const findings = judge(r);
	const pending = (notes: string) => ({
		status: "pending",
		evidence: "source-inspected",
		candidate_evidence: null,
		notes,
	});
	if (findings.length > 0)
		return pending(
			`Pending: ${JUDGE} finds ${findings.length} in ${read}: ${findings.slice(0, 5).join("; ")}.`,
		);
	if (spec.waits)
		return pending(
			`Pending: waits for ${spec.waits}. ${JUDGE} finds the rest of the contract in ${read}.`,
		);
	return {
		status: "pass",
		evidence: "executed",
		candidate_evidence: read,
		notes: `Judged by ${JUDGE} from ${read}.`,
	};
}

/** Each rows file that holds a written row, as this judge gives it: the written rows' outcome fields change, every other row stays. */
export function recordRowWrites(
	root: string,
	r: MatrixRecords,
): [string, string][] {
	const sets = [
		...new Set(Object.values(RECORD_ROWS).map((s) => s.set)),
	].sort();
	return sets.map((name) => {
		const spec = readRegistry(root).sets.find((s) => s.name === name);
		if (!spec) throw new Error(`set ${name} is not registered`);
		const path = `rebuild/${spec.file}`;
		const rows = readFileSync(join(root, path), "utf8")
			.split("\n")
			.filter((l) => l.length > 0)
			.map((l) => JSON.parse(l) as Row);
		for (const [id, s] of Object.entries(RECORD_ROWS))
			if (s.set === name && !rows.some((row) => row.id === id))
				throw new Error(`${id}: no row in ${path}`);
		return [
			path,
			canonicalJsonl(
				rows.map((row) =>
					String(row.id) in RECORD_ROWS &&
					RECORD_ROWS[String(row.id)]?.set === name
						? { ...row, ...recordOutcome(String(row.id), r) }
						: row,
				),
			),
		];
	});
}

/** A committed rows file whose written rows differ from what the judge gives. */
export function recordRowFindings(root: string, r: MatrixRecords): string[] {
	return recordRowWrites(root, r)
		.filter(([path, text]) => readFileSync(join(root, path), "utf8") !== text)
		.map(
			([path]) =>
				`${path} is stale: run bun scripts/rebuild/100-offline-matrix.ts`,
		);
}
