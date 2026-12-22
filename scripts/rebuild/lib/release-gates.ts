// The committed record of the release gates that ran on the finished files of
// the candidate (`_docs/16-rebuild.md` → Release gate record), and which waits
// of the acceptance rows it ends. No commit holds those files, so the record
// keeps the lines each gate printed, and this file judges the lines again.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readBuild } from "./candidate-builds";
import { VERSION_FILE } from "./host-inputs";
import { readReceipt, signedCandidate } from "./signed-candidate";

export const GATES_RECORD = "rebuild/release-gates.json";
export const RELEASE_GATE = "scripts/05-detect-failures.sh";
export const SIGNING_CHECK = "scripts/manual/11-verify-sparkle-signing.sh";
export const SHIPPED_CHECK = "scripts/rebuild/09-signed-candidate.ts --shipped";

export interface GateRun {
	exit: number | null;
	/** What it printed, without machine paths and the certificate's owner. */
	lines: string[];
}

export interface GatesRecord {
	/** The commit the app was built from. */
	commit: string;
	version: string;
	image_sha256: string;
	runs: Record<string, GateRun>;
}

export interface GateFacts {
	commit: string;
	/** The signed archive that the guest runs installed. */
	tar_sha256: string;
	machos: number;
	/** The code items that carry a signature of their own. */
	signatures: number;
	/** What `public/stable` names now. */
	published: { version: string; sha256: string };
}

/** Sparkle's files, which YEN neither rebuilds nor thins (`scripts/lib/bundle-arch-policy.sh`). */
const UNIVERSAL_FILES = 5;

const UNITS = [
	"build-artifacts",
	"consistency",
	"critical-files",
	"fingerprint-gate",
	"security",
	"url-scan-gate",
];

type Line = [RegExp, string];

/** Each line a run must have printed, and what its absence means. */
function expected(f: GateFacts): Record<string, Line[]> {
	return {
		[SHIPPED_CHECK]: [
			[
				new RegExp(
					`^RAN\\|signed-candidate\\|shipped files=[1-9]\\d* macho=${f.machos} secure_timestamps=${f.signatures} tested=${f.tar_sha256} findings=0$`,
				),
				"the app is not the tested candidate with new signatures",
			],
		],
		spctl: [
			[/: accepted$/, "Gatekeeper does not accept the app"],
			[/^source=Notarized Developer ID$/, "the app is not notarized"],
		],
		stapler: [
			[/^The validate action worked!$/, "the image has no stapled ticket"],
		],
		[RELEASE_GATE]: [
			[
				/^Verified macOS 27\.0 for YEN /,
				"no program states macOS 27.0 as its floor",
			],
			[
				new RegExp(
					`^RAN\\|build-artifacts\\|.* sparkle_files=${UNIVERSAL_FILES} .* macho_arm64_only=${f.machos - UNIVERSAL_FILES} macho_exempt=${UNIVERSAL_FILES}$`,
				),
				`not every Mach-O file is arm64-only but Sparkle's ${UNIVERSAL_FILES}`,
			],
			[
				/^RAN\|security\|image_app=[0-9a-f]{40} /,
				"the app of the image was not compared",
			],
			[/^RAN\|consistency\|.* feed_files=[1-9]\d*$/, "the feed was not judged"],
			...UNITS.map(
				(unit): Line => [
					new RegExp(`^RAN\\|${unit}\\|(?!.*unchecked)`),
					`${unit} did not run whole`,
				],
			),
			[
				// Its 7th unit names the changes of the checkout, and a clean one has none.
				/^RECEIPT gate=05-detect-failures ran=(?:6 skipped=1|7 skipped=0) declared=7 result=PASS$/,
				"the gate gave no passing receipt",
			],
		],
		[SIGNING_CHECK]: [
			[
				/^OK: Public key matches: /,
				"the app of the image holds another update key than the source",
			],
			[/^OK: Signature format valid: /, "the feed holds no signature"],
			[/^Verification PASSED$/, "the check did not pass"],
		],
	};
}

function runFindings(r: GatesRecord, f: GateFacts, name: string): string[] {
	const run = r.runs[name];
	if (!run) return [`${name}: no run`];
	return [
		...(run.exit === 0 ? [] : [`${name}: exit ${run.exit}`]),
		...(expected(f)[name] ?? [])
			.filter(([line]) => !run.lines.some((l) => line.test(l)))
			.map(([, why]) => `${name}: ${why}`),
	];
}

/** Why the record is not of the files that ship. */
function identityFindings(r: GatesRecord, f: GateFacts): string[] {
	const other =
		f.published.version === r.version &&
		f.published.sha256 !== "" &&
		f.published.sha256 !== r.image_sha256;
	return [
		...(r.commit === f.commit ? [] : ["the app is of another commit"]),
		...(other ? [`${VERSION_FILE} names another image of ${r.version}`] : []),
	];
}

/** The runs that must stand before a gate's own run proves anything. */
const NEEDS: Record<string, string[]> = {
	[RELEASE_GATE]: [SHIPPED_CHECK, "spctl", "stapler", RELEASE_GATE],
	// It reads only the signature's form when the signing key is out of reach;
	// the release gate verifies the signature itself with the app's public key.
	[SIGNING_CHECK]: [
		SHIPPED_CHECK,
		"spctl",
		"stapler",
		RELEASE_GATE,
		SIGNING_CHECK,
	],
};

const missing = `${GATES_RECORD} is missing`;

/** Everything that keeps the record from proving a gate; empty when it stands. */
export function gateFindings(r: GatesRecord | null, f: GateFacts): string[] {
	if (!r) return [missing];
	return [
		...identityFindings(r, f),
		...Object.keys(expected(f)).flatMap((name) => runFindings(r, f, name)),
	];
}

/** Which record ends a wait of a row, and the words the row's note cites it with. */
export type Ends = Record<string, { file: string; by: string }>;

/** The waits that the record ends. */
export function gateEnds(r: GatesRecord | null, f: GateFacts): Ends {
	if (!r || identityFindings(r, f).length > 0) return {};
	return Object.fromEntries(
		Object.entries(NEEDS)
			.filter(([, runs]) =>
				runs.every((n) => runFindings(r, f, n).length === 0),
			)
			.map(([script]) => [
				`run ${script}`,
				{
					file: GATES_RECORD,
					by: `${script.split("/").pop()} on the finished files of ${r.commit.slice(0, 8)}`,
				},
			]),
	);
}

export function readGatesRecord(root: string): GatesRecord | null {
	const path = join(root, GATES_RECORD);
	return existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as GatesRecord)
		: null;
}

export function readGateFacts(root: string): GateFacts {
	const candidate = signedCandidate(root);
	const { version, sha256 } = JSON.parse(
		readFileSync(join(root, VERSION_FILE), "utf8"),
	);
	return {
		commit: candidate.commit,
		tar_sha256: candidate.tar_sha256,
		machos: readBuild(root).machos.length,
		signatures: readReceipt(root).items.length,
		published: { version, sha256 },
	};
}
