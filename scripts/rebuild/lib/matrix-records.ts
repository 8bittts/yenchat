// Matrix rows that a record of each build answers, with no test to run
// (`_docs/16-rebuild.md` → Offline rows on both builds). Each judge takes the
// row's contract and looks for it in what was read from the built candidate
// and from the published release; it returns every way the contract fails.

import { readFileSync } from "node:fs";
import { join } from "node:path";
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
}

const INFO = "Contents/Info.plist";
const PROBES = "rebuild/guest/probes";

export function readMatrixRecords(root: string): MatrixRecords {
	const text = (p: string) => readFileSync(join(root, p), "utf8");
	const json = <T>(p: string) => JSON.parse(text(p)) as T;
	const lines = <T>(p: string) =>
		text(p)
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l) as T);
	const snapshot = json<{ reference: Entry[] }>(
		"rebuild/tracked/bundle-snapshot.json",
	);
	const policy = text("scripts/lib/bundle-arch-policy.sh");
	const list = /ARM64_EXEMPT_UNIVERSAL_MACHO=\(\n([\s\S]*?)\n\)/.exec(policy);
	return {
		archExempt: [...(list?.[1] ?? "").matchAll(/"([^"]+)"/g)].map(
			(m) => m[1] as string,
		),
		bundle: json<{ entries: Entry[] }>(
			"rebuild/build/candidate/parity-bundle.json",
		).entries,
		gates: lines("rebuild/rows/candidate-gates.jsonl"),
		manifest: json<{ bundle_manifest: { path: string; type: string }[] }>(
			"rebuild/build/candidate/root.json",
		).bundle_manifest,
		release: lines("rebuild/captures/reference-artifact-files.jsonl"),
		releaseKeys:
			snapshot.reference.find((e) => e.path === INFO)?.plist_keys ?? {},
		releaseSigned: json<{ signatures: { reference: CodeItem[] } }>(
			"rebuild/tracked/host-exit-runs.json",
		).signatures.reference,
		shells: {
			candidate: json(`${PROBES}/cp-shell-on.json`),
			release: json(`${PROBES}/sh-shell-on.json`),
		},
		signed: json<{ items: CodeItem[] }>("rebuild/build/candidate/signed.json")
			.items,
		toolchain: readBundleToolchain(root),
	};
}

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
};

export function recordFindingsOf(r: MatrixRecords): string[] {
	return Object.entries(RECORD_JUDGES).flatMap(([id, judge]) =>
		judge(r).map((f) => `${id}: ${f}`),
	);
}
