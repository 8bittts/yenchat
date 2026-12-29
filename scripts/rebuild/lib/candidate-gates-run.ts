// The release gates that can read a tracked-host bundle, and how one is run
// (`_docs/16-rebuild.md` → Candidate root → Candidate gates).
//
// A gate runs from its own file: a whole script, a function the file defines,
// or a block of `05-detect-failures.sh` cut out between two of its own lines.
// No gate text is copied here. Every shell gate runs under a sandbox that
// refuses the network, a write outside the scratch folder, and the execution
// of a file inside it, where the bundle lies.
// That last rule also makes `[ -x file ]` answer no. The two gates that ask it
// run with a rule that refuses scripts only, and `tests/245` shows that the
// one of them that meets a Mach-O file executes none.

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	baselinePath,
	commitVendorPins,
	digestTree,
	rosterVendors,
	VENDOR_ROSTER,
	vendoredPinFindings,
} from "./build-root";
import { admitEngine, ENGINE_STRUCTURE } from "./candidate-root";
import { CANDIDATE_RECORD } from "./candidate-root-build";
import { REPO_ROOT, toolchainBin } from "./host";
import { libraryFindings } from "./released-library";
import { ENGINE_FILE, SHARE_FILE } from "./tracked-host";
import { LIBRARY_INPUT, VT_PIN, vtPin } from "./vt-static";

const DETECT = "scripts/05-detect-failures.sh";
const NOTICE_TEST = "tests/171-third-party-notices.test.ts";

export type Subject = "bundle" | "inputs" | "signature";

export interface GateContext {
	/** The checkout whose gates run. */
	root: string;
	/** The scratch folder: it holds the bundle, the inputs and the temp folder. */
	scratch: string;
	app: string;
	/** The candidate as it was built: the release strips `app` before it signs it. */
	built: string;
	/** A folder with the notices, baselines, vendored tools and engine artifact at their repository paths. */
	inputs: string;
	/** The allowlist the fingerprint scan reads. */
	allowlist: string;
	/** True for a candidate without the engine, whose inputs hold the released library in its place. */
	library?: boolean;
}

export interface GateRun {
	passed: boolean;
	/** One line per stated reason, with the run's folders replaced by names. */
	issues: string[];
}

export interface Gate {
	id: string;
	subject: Subject;
	file: string;
	/** The function, the block or the mode of `file` that judges. */
	unit: string;
	/** The other files the verdict depends on. */
	reads: string[];
	run: (ctx: GateContext, gate: Gate) => GateRun;
}

const END = "YEN-GATE-END";

// ------------------------------------------------------------------- sandbox

/** What a gate may not execute: any file in the scratch folder, or any script but perl's `shasum`. */
export type ExecRule = "no-scratch-file" | "no-script";

/** The sandbox profile of one run; `scratch` is a resolved path. */
export function sandboxProfile(scratch: string, rule: ExecRule): string {
	return [
		"(version 1)",
		"(allow default)",
		"(deny network*)",
		rule === "no-script"
			? '(deny process-exec-interpreter (require-not (literal "/usr/bin/perl")))'
			: `(deny process-exec (subpath "${scratch}"))`,
		"(deny file-write* (require-not (require-any",
		`  (subpath "${scratch}")`,
		'  (subpath "/dev")',
		// gate-receipt.sh keeps its receipt in `mktemp -t`, which ignores TMPDIR.
		'  (regex #"^/private/var/folders/[^/]+/[^/]+/T/yen-gate-"))))',
	].join("\n");
}

export interface Spawned {
	status: number | null;
	out: string;
}

/** Run a command under the sandbox with an environment of its own. */
export function sandboxed(
	scratch: string,
	command: string[],
	rule: ExecRule = "no-scratch-file",
): Spawned {
	const r = spawnSync(
		"/usr/bin/sandbox-exec",
		["-p", sandboxProfile(scratch, rule), ...command],
		{
			cwd: scratch,
			encoding: "utf8",
			maxBuffer: 64 * 1024 * 1024,
			env: {
				NODE_ENV: "test",
				HOME: scratch,
				TMPDIR: join(scratch, "tmp"),
				PATH: `${toolchainBin()}:/usr/bin:/bin:/usr/sbin:/sbin`,
				LC_ALL: "en_US.UTF-8",
			},
		},
	);
	if (r.error) throw r.error;
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

// ---------------------------------------------------------------- gate text

/** The lines of `text` from the one line equal to `first` to the next line equal to `last`. */
export function blockOf(text: string, first: string, last: string): string {
	const lines = text.split("\n");
	const starts = lines.flatMap((l, i) => (l.trim() === first ? [i] : []));
	if (starts.length !== 1)
		throw new Error(`${starts.length} lines read "${first}", expected one`);
	const from = starts[0] as number;
	const to = lines.findIndex((l, i) => i >= from && l === last);
	if (to < 0) throw new Error(`no line "${last}" after "${first}"`);
	return lines.slice(from, to + 1).join("\n");
}

/** The definition of a shell function as its file writes it. */
export function functionOf(text: string, name: string): string {
	return blockOf(text, `${name}() {`, "}");
}

const detectText = (root: string): string =>
	readFileSync(join(root, DETECT), "utf8");

/** A program that runs blocks of 05 with that file's own `fail` and names. */
export function detectProgram(
	text: string,
	functions: string[],
	body: string,
): string {
	return [
		"set -euo pipefail",
		'REPO_ROOT="$ROOT"',
		'source "$REPO_ROOT/scripts/lib/required-app-bins.sh"',
		"set_required_app_bins",
		"FAILED=0",
		'DETAILS=""',
		'BUILT_APP="$APP"',
		'INFO_PLIST="$BUILT_APP/Contents/Info.plist"',
		'RESOURCES="$BUILT_APP/Contents/Resources"',
		...["fail", ...functions].map((f) => functionOf(text, f)),
		body,
		'echo -e "$DETAILS"',
		`echo "${END} $FAILED"`,
	].join("\n");
}

// ----------------------------------------------------------------- reading

/** Folder names for the run's paths, so a reason reads the same in every run. */
export function neutral(line: string, ctx: GateContext): string {
	const names: [string, string][] = [
		[ctx.app, "<app>"],
		[ctx.built, "<built app>"],
		[ctx.inputs, "<inputs>"],
		[ctx.scratch, "<scratch>"],
		[ctx.root, "<repo>"],
	];
	return names.reduce((l, [path, name]) => l.replaceAll(path, name), line);
}

/** A verdict from a gate's output: it passed only when it reached its end, returned 0 and gave no reason. */
export function verdict(
	run: Spawned,
	reason: RegExp,
	ctx: GateContext,
): GateRun {
	const lines = run.out.split("\n");
	const issues = lines.flatMap((l) => {
		const m = reason.exec(l);
		return m ? [neutral((m[1] as string).trim(), ctx)] : [];
	});
	const end = lines.find((l) => l.startsWith(`${END} `));
	const status = end ? end.slice(END.length + 1) : null;
	if (status === null) issues.push("the gate stopped before its end");
	else if (status !== "0" && issues.length === 0)
		issues.push(`the gate returned ${status} and gave no reason`);
	return { passed: issues.length === 0, issues };
}

function bash(
	ctx: GateContext,
	program: string,
	reason: RegExp,
	rule?: ExecRule,
): GateRun {
	const named = `ROOT="$1"; APP="$2"; INPUTS="$3"; ALLOWLIST="$4"; BUILT="$5"\n${program}`;
	const args = [ctx.root, ctx.app, ctx.inputs, ctx.allowlist, ctx.built];
	const run = sandboxed(
		ctx.scratch,
		["/bin/bash", "-c", named, "gate", ...args],
		rule,
	);
	return verdict(run, reason, ctx);
}

const ERROR = /^\s*(?:ERROR: )(.+)$/;
const ANY = new RegExp(`^(?!${END} )(.+)$`);
const DETAIL = /^ {4}X (.+)$/;
const FINGERPRINT = /^ {2}! (.+)$/;
const FAIL = /^FAIL (.+)$/;

/** A whole script or a sourced function: `status` is what it returned. */
const shell =
	(program: string, reason: RegExp, rule?: ExecRule) =>
	(ctx: GateContext): GateRun =>
		bash(
			ctx,
			`status=0\n${program} || status=$?\necho "${END} $status"`,
			reason,
			rule,
		);

/** A block of 05, with the functions it calls. */
const block =
	(first: string, last: string, functions: string[] = [], rule?: ExecRule) =>
	(ctx: GateContext): GateRun => {
		const text = detectText(ctx.root);
		const body = blockOf(text, first, last);
		return bash(ctx, detectProgram(text, functions, body), DETAIL, rule);
	};

/** A finding of 13 without its line number, and without a sample too long to read. */
export function fingerprintLine(line: string): string {
	const m = /^([^|]+\|[^|]+?)(?::\d+)?\|(.*)$/.exec(line);
	if (!m) return line;
	const sample = (m[2] as string).trim();
	return `${m[1]}|${sample.length > 80 ? "<long sample>" : sample}`;
}

function fingerprints(ctx: GateContext): GateRun {
	const r = shell(
		'bash "$ROOT/scripts/13-scan-artifact-fingerprints.sh" --app "$APP" --allowlist "$ALLOWLIST"',
		FINGERPRINT,
	)(ctx);
	const issues = [...new Set(r.issues.map(fingerprintLine))].sort();
	return { passed: r.passed, issues };
}

/** The credential and URL scan of 05 on the bundle's Info.plist, the one bundle file 05 gives it. */
function plistUrls(ctx: GateContext): GateRun {
	const program = detectProgram(
		detectText(ctx.root),
		[
			"to_lowercase",
			"repo_relative_path",
			"is_domain_allowlisted",
			"extract_urls_from_text_artifact",
			"run_artifact_credential_url_scan",
		],
		[
			'[ -s "$INFO_PLIST" ] || fail "no Info.plist to scan"',
			'run_artifact_credential_url_scan "$TMPDIR/urls" "$REPO_ROOT/scripts/lib/artifact-url-domain-allowlist.txt" "$INFO_PLIST"',
			'while IFS= read -r line; do fail "$line"; done < "$TMPDIR/urls"',
		].join("\n"),
	);
	const r = bash(ctx, program, DETAIL);
	// The place of a credential-shaped value moves with the build, so the record
	// holds this text for it.
	const issues = r.issues.map((l) =>
		l.replace(/^(credential-pattern\|[^|]+\|).*$/, "$1<line with the value>"),
	);
	return { passed: r.passed, issues };
}

/** The pin test of `tests/171`, run from the inputs folder, which it reads as the repository. */
function noticePins(ctx: GateContext): GateRun {
	const r = spawnSync(
		process.execPath,
		[
			"test",
			join(ctx.root, NOTICE_TEST),
			"-t",
			"the notice carries every shipped component at its current pin",
		],
		{
			cwd: ctx.inputs,
			encoding: "utf8",
			env: { NODE_ENV: "test", HOME: ctx.scratch, PATH: "/usr/bin:/bin" },
		},
	);
	const out = `${r.stdout}${r.stderr}`;
	const count = (word: string) =>
		Number(new RegExp(`^\\s*(\\d+) ${word}$`, "m").exec(out)?.[1] ?? 0);
	if (count("pass") === 1 && count("fail") === 0 && r.status === 0)
		return { passed: true, issues: [] };
	const stale = [...out.matchAll(/^\+\s+"([^"]+)",?$/gm)].map(
		(m) => `notice section at another pin: ${m[1]}`,
	);
	return {
		passed: false,
		issues: stale.length > 0 ? stale : ["the pin test did not run"],
	};
}

const found = (issues: string[]): GateRun => ({
	passed: issues.length === 0,
	issues,
});

/** The candidate root's check of the vendored tools against the pins of the commit it built (`86-candidate-root.ts`). */
function vendoredInputs(ctx: GateContext): GateRun {
	const { commit } = JSON.parse(
		readFileSync(join(ctx.root, CANDIDATE_RECORD), "utf8"),
	) as { commit: string };
	return found(
		vendoredPinFindings(
			commitVendorPins(ctx.root, commit),
			digestTree(join(ctx.inputs, "yen-terminal/customizations/vendor")),
		).map((f) =>
			f.replace(
				/has digest [0-9a-f]{64}, its pin is [0-9a-f]{64}$/,
				"has another digest",
			),
		),
	);
}

/**
 * The tracked build's check of the engine artifact (`54-tracked-build.ts`).
 * Each build of one source gives a library of other bytes, so the library is
 * judged by its members and symbols, and every other file by its bytes. A
 * changed code byte that keeps both passes here: `86-candidate-root.ts` builds
 * the shipped app from source and compares the code of the library it rebuilds.
 * A candidate without the engine links the released library, which every file
 * of the pinned archive proves by its bytes.
 */
const engineArtifact = (ctx: GateContext): GateRun =>
	found(
		ctx.library
			? libraryFindings(join(ctx.inputs, LIBRARY_INPUT), vtPin(ctx.root)).map(
					(f) => `library: ${f.detail} ${f.path}`,
				)
			: admitEngine(ctx.root, ctx.inputs).findings,
	);

// ------------------------------------------------------------------- gates

const LIB = "scripts/lib";
const RELEASE = "scripts/release";
const RECEIPT = `${LIB}/gate-receipt.sh`;
const BINS = `${LIB}/required-app-bins.sh`;
const ARCH = `${LIB}/bundle-arch-policy.sh`;
const SIGNATURE = `${LIB}/signature-utils.sh`;
const NOTICES = `${LIB}/third-party-notices.sh`;
const ENGINES = "scripts/rebuild/68-linked-engines.ts";

/** The baseline file of each tool of the roster, the engine's included. */
export const BASELINES = rosterVendors(
	readFileSync(join(REPO_ROOT, VENDOR_ROSTER), "utf8"),
).map((v) => baselinePath(v.tool));

/** The host project's Swift package pins, which name the Sparkle that ships. */
export const SWIFT_PINS =
	"yen-app/YEN.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved";

export const GATES: Gate[] = [
	{
		id: "macos-floor",
		subject: "bundle",
		file: `${LIB}/verify-macos-floor.sh`,
		unit: "the script",
		reads: ["yen-cli/lib/macos-version.sh"],
		run: shell('bash "$ROOT/scripts/lib/verify-macos-floor.sh" "$APP"', ERROR),
	},
	{
		id: "bundle-arch",
		subject: "bundle",
		file: ARCH,
		unit: "verify_bundle_arm64_only",
		reads: [SIGNATURE],
		run: shell(
			'source "$ROOT/scripts/lib/bundle-arch-policy.sh"; verify_bundle_arm64_only "$APP"',
			ERROR,
		),
	},
	{
		id: "required-resources",
		subject: "bundle",
		file: `${LIB}/bundle-required-resources.sh`,
		unit: "verify_bundle_required_resources",
		reads: [`${LIB}/bundle-required-resources.txt`],
		run: shell(
			'source "$ROOT/scripts/lib/bundle-required-resources.sh"; verify_bundle_required_resources "$APP"',
			ERROR,
		),
	},
	{
		id: "path-names",
		subject: "bundle",
		file: `${LIB}/verify-decomposed-paths.py`,
		unit: "the script",
		reads: [],
		run: shell(
			'python3 "$ROOT/scripts/lib/verify-decomposed-paths.py" "$APP"',
			ERROR,
		),
	},
	{
		id: "bundled-notices",
		subject: "bundle",
		file: NOTICES,
		unit: "third_party_notices_bundle_issues",
		reads: [],
		run: shell(
			'source "$ROOT/scripts/lib/third-party-notices.sh"; third_party_notices_bundle_issues "$ROOT" "$APP"',
			ANY,
		),
	},
	{
		id: "vendor-audit",
		subject: "bundle",
		file: "scripts/12-verify-vendor-audit.sh",
		unit: "--app",
		reads: [
			RECEIPT,
			`${LIB}/units/12-verify-vendor-audit.units`,
			VENDOR_ROSTER,
			SIGNATURE,
			BINS,
			ARCH,
			`${RELEASE}/macho-code.py`,
			`${RELEASE}/sparkle-pins.json`,
			...BASELINES,
		],
		run: shell(
			'bash "$ROOT/scripts/12-verify-vendor-audit.sh" --app "$APP"',
			ERROR,
			"no-script",
		),
	},
	{
		id: "linked-engines",
		subject: "bundle",
		file: ENGINES,
		unit: "--bundle",
		reads: [
			"scripts/rebuild/lib/build-maps.ts",
			"scripts/rebuild/lib/exit-data.ts",
			"scripts/rebuild/lib/host.ts",
			"scripts/rebuild/lib/linked-engines.ts",
			"rebuild/rows/host-surface.jsonl",
			"rebuild/sets.json",
		],
		run: shell(
			`"${process.execPath}" "$ROOT/${ENGINES}" --bundle "$APP" --built "$BUILT"`,
			FAIL,
		),
	},
	{
		id: "fingerprints",
		subject: "bundle",
		file: "scripts/13-scan-artifact-fingerprints.sh",
		unit: "--app, enforce mode",
		reads: [
			RECEIPT,
			`${LIB}/build-paths.sh`,
			`${LIB}/host-app.sh`,
			`${LIB}/units/13-scan-artifact-fingerprints.units`,
			`${LIB}/version-utils.sh`,
			`${LIB}/upstream.sh`,
			`${LIB}/fingerprint-allowlist.txt`,
			`${RELEASE}/scan-text.py`,
			`${RELEASE}/text-allowances.json`,
		],
		run: fingerprints,
	},
	{
		id: "bundle-identifiers",
		subject: "bundle",
		file: DETECT,
		unit: "block: Bundle ID",
		reads: [BINS],
		run: block("# Bundle ID", "NESTED_IDS"),
	},
	{
		id: "bundled-cli",
		subject: "bundle",
		file: DETECT,
		unit: "block: CLI bundled",
		reads: [BINS],
		run: block(
			"# CLI bundled",
			'    [ ! -d "$RESOURCES/commands" ] && fail "CLI commands directory missing"',
			[],
			"no-script",
		),
	},
	{
		id: "bin-inventory",
		subject: "bundle",
		file: DETECT,
		unit: "block: Detect unexpected Mach-O binaries",
		reads: [BINS],
		run: block(
			"# Detect unexpected Mach-O binaries not in REQUIRED_APP_BINS",
			"    done",
		),
	},
	{
		id: "plist-urls",
		subject: "bundle",
		file: DETECT,
		unit: "run_artifact_credential_url_scan",
		reads: [BINS, `${LIB}/artifact-url-domain-allowlist.txt`],
		run: plistUrls,
	},
	{
		id: "bundle-credentials",
		subject: "bundle",
		file: DETECT,
		unit: "block: Credential-shaped values",
		reads: [BINS],
		run: block(
			"# Credential-shaped values in any file of the app, by path only",
			"    fi",
			["bundle_credential_files"],
		),
	},
	{
		id: "source-notices",
		subject: "inputs",
		file: NOTICES,
		unit: "third_party_notices_source_issues",
		reads: BASELINES,
		run: shell(
			'source "$ROOT/scripts/lib/third-party-notices.sh"; third_party_notices_source_issues "$INPUTS"',
			ANY,
		),
	},
	{
		id: "notice-pins",
		subject: "inputs",
		file: NOTICE_TEST,
		unit: "test: the notice carries every shipped component at its current pin",
		reads: [
			`${LIB}/third-party-components.ts`,
			"yen-terminal/customizations/third-party-components.json",
			SHARE_FILE,
			SWIFT_PINS,
		],
		run: noticePins,
	},
	{
		id: "vendored-inputs",
		subject: "inputs",
		file: "scripts/rebuild/lib/build-root.ts",
		unit: "vendoredPinFindings",
		reads: [CANDIDATE_RECORD, VENDOR_ROSTER],
		run: vendoredInputs,
	},
	{
		id: "engine-artifact",
		subject: "inputs",
		file: "scripts/rebuild/lib/candidate-root.ts",
		unit: "admitEngine",
		reads: [
			ENGINE_FILE,
			ENGINE_STRUCTURE,
			VT_PIN,
			"scripts/rebuild/lib/released-library.ts",
		],
		run: engineArtifact,
	},
	{
		id: "signature",
		subject: "signature",
		file: DETECT,
		unit: "block: Check 2: Security, to the app signature",
		reads: [BINS],
		run: block(
			'CODESIGN_OUTPUT=$(codesign -d --verbose=2 "$BUILT_APP" 2>&1 || echo "")',
			'    codesign --verify --deep --strict "$BUILT_APP" 2>&1 >/dev/null || fail "App signature invalid"',
		),
	},
];

export function runGates(
	ctx: GateContext,
	subject: Subject,
): Record<string, GateRun> {
	const gates = GATES.filter((g) => g.subject === subject);
	return Object.fromEntries(gates.map((g) => [g.id, g.run(ctx, g)]));
}
