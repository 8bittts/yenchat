// The release's own signing code for `09-signed-candidate.ts`
// (`_docs/16-rebuild.md` → Candidate root → Signed copy).
//
// What is signed, in which order, with which entitlements and how it is judged
// stays in `finalize-build-phases/03-sign.sh`; no list is copied here. The
// phase is cut at two of its own lines, and three things differ from a release:
// - the phase's first block archives the symbols of a release, so `REPLACED`
//   names it and the tool runs `strip_build_paths` alone;
// - `sign_with_retry` (02-services.sh) asks for a secure timestamp, which
//   contacts Apple, so its `--timestamp` becomes `--timestamp=none`;
// - `codesign` is a wrapper with a time limit that logs each call.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { functionOf } from "./candidate-gates-run";

export const SIGN_PHASE = "scripts/lib/finalize-build-phases/03-sign.sh";
export const SERVICES_PHASE =
	"scripts/lib/finalize-build-phases/02-services.sh";
export const SIGNING_CONSTANTS = "scripts/lib/signing-constants.sh";
/** The release entitlements 01-preflight.sh names (`YEN_HOST_ENTITLEMENTS`, scripts/lib/host-app.sh). */
export const ENTITLEMENTS = "yen-app/inherited/macos/YEN.entitlements";
export const PROGRAM_END = "YEN-SIGNED-COPY-END";

/** The phase's commands before its path-name check: they archive and strip. */
export const REPLACED = [
	'require_finalize_source "$REPO_ROOT/scripts/lib/build-paths.sh"',
	'source "$REPO_ROOT/scripts/lib/build-paths.sh"',
	'CANDIDATE_SYMBOLS=""',
	'if [ -n "${FINALIZE_APP:-}" ]; then',
	'CANDIDATE_SYMBOLS=$(mktemp -d "${TMPDIR:-/tmp}/yen-candidate-symbols.XXXXXX")',
	'if ! unpack_candidate_symbols "$SYMBOLS_PATH" "$REPO_ROOT/rebuild/build/candidate/pack.json" "$EXPECTED_COMMIT" "$CANDIDATE_SYMBOLS"; then',
	'rm -rf "$CANDIDATE_SYMBOLS"',
	'echo "  ERROR: The app is not ready to sign (candidate symbols)"',
	"exit 1",
	"fi",
	'SYMBOLS_PATH="$CANDIDATE_SYMBOLS"',
	"fi",
	'echo "  Archiving symbols and removing build paths..."',
	'STRIP_RECEIPTS=$(mktemp "${TMPDIR:-/tmp}/yen-strip-receipts.XXXXXX")',
	'if ! prepare_release_app "$BUILD_PATH" "$SYMBOLS_PATH" "$REPO_ROOT" > "$STRIP_RECEIPTS" ||',
	'! require_strip_receipts "$BUILD_PATH" "$STRIP_RECEIPTS"; then',
	'cat "$STRIP_RECEIPTS"',
	'rm -f "$STRIP_RECEIPTS"',
	'[ -z "$CANDIDATE_SYMBOLS" ] || rm -rf "$CANDIDATE_SYMBOLS"',
	'echo "  ERROR: The app is not ready to sign (symbol archive, strip receipts or build paths)"',
	"exit 1",
	"fi",
	'cat "$STRIP_RECEIPTS"',
	'rm -f "$STRIP_RECEIPTS"',
	'[ -z "$CANDIDATE_SYMBOLS" ] || rm -rf "$CANDIDATE_SYMBOLS"',
];
const SIGN_FROM =
	'require_finalize_source "$REPO_ROOT/scripts/lib/verify-decomposed-paths.py"';
const JUDGE_FROM = "# Verify Sparkle helper entitlements";

/** The text before and from the one line equal to `line`. */
function cutAt(text: string, line: string): [string, string] {
	const lines = text.split("\n");
	const at = lines.flatMap((l, i) => (l === line ? [i] : []));
	if (at.length !== 1)
		throw new Error(`${SIGN_PHASE}: ${at.length} lines read "${line}"`);
	const i = at[0] as number;
	return [lines.slice(0, i).join("\n"), lines.slice(i).join("\n")];
}

const commands = (text: string): string[] =>
	text
		.split("\n")
		.map((l) => l.trim())
		.filter((l) => l !== "" && !l.startsWith("#"));

export interface PhaseParts {
	/** The path-name check, every signature, and the entitlements check. */
	sign: string;
	/** The checks that require the release team everywhere, and the fingerprint scan. */
	judge: string;
}

/** The phase after its first block, in two parts; throws when that block is not `REPLACED`. */
export function phaseParts(text: string): PhaseParts {
	const [head, rest] = cutAt(text, SIGN_FROM);
	if (commands(head).join("\n") !== REPLACED.join("\n"))
		throw new Error(
			`${SIGN_PHASE}: the block before the path-name check changed; the signed copy would miss what it does`,
		);
	const [sign, judge] = cutAt(rest, JUDGE_FROM);
	return { sign, judge };
}

/** The release's `sign_with_retry` without a secure timestamp. */
export function signFunction(text: string): string {
	const body = functionOf(text, "sign_with_retry");
	const calls = body.match(/\bcodesign --/g)?.length ?? 0;
	const stamped = body.match(/ --timestamp /g)?.length ?? 0;
	if (calls === 0 || calls !== stamped)
		throw new Error(
			`${SERVICES_PHASE}: ${calls} codesign calls and ${stamped} with --timestamp`,
		);
	return body.replaceAll(" --timestamp ", " --timestamp=none ");
}

/** What no program of the tool may hold: each contacts Apple, or leaves the wrapper. */
export const REFUSED_IN_PROGRAM: [RegExp, string][] = [
	[/--timestamp(?!=none(\s|$))/, "a secure timestamp"],
	[/\bnotarytool\b/, "notarytool"],
	[/\bstapler\b/, "stapler"],
	[/\bspctl\b/, "spctl"],
	[/\baltool\b/, "altool"],
	[/--check-notarization\b/, "a notarization check"],
	[/\b(curl|nscurl|ssh|scp|nc)\s/, "a network tool"],
	[/\/codesign\b/, "codesign by its path"],
	[
		/\barchive_symbols\b|\bprepare_release_app\b|\bunpack_candidate_symbols\b/,
		"the symbol archive",
	],
];

const withoutComments = (text: string): string =>
	text
		.split("\n")
		.filter((l) => !l.trim().startsWith("#"))
		.join("\n");

export function programFindings(text: string): string[] {
	const code = withoutComments(text);
	return REFUSED_IN_PROGRAM.filter(([p]) => p.test(code)).map(
		([, name]) => `the signing program holds ${name}`,
	);
}

/** Who signs: the release's identity, or no certificate for a rehearsal. */
export type Signer = "release" | "ad-hoc";

/**
 * One part of the phase as a whole bash program. `$1` is the checkout and `$2`
 * the app. It prints PROGRAM_END only when the phase's text reached its end.
 */
export function signingProgram(
	root: string,
	part: keyof PhaseParts,
	signer: Signer,
): string {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	const program = [
		"set -e",
		"set -o pipefail",
		'REPO_ROOT="$1"',
		'BUILD_PATH="$2"',
		`ENTITLEMENTS_PATH="$REPO_ROOT/${ENTITLEMENTS}"`,
		`source "$REPO_ROOT/${SIGNING_CONSTANTS}"`,
		...(signer === "ad-hoc" ? ['SIGNING_IDENTITY="-"'] : []),
		'require_finalize_source() { [ -r "$1" ] || { echo "missing: $1"; exit 1; }; }',
		"SIGN_TIMESTAMP_PRESSURE_SEEN=0",
		signFunction(read(SERVICES_PHASE)),
		phaseParts(read(SIGN_PHASE))[part],
		`echo ${PROGRAM_END}`,
		"",
	].join("\n");
	const findings = programFindings(program);
	if (findings.length > 0) throw new Error(findings.join("; "));
	return program;
}

// --------------------------------------------------------- codesign wrapper

/** A `codesign` call that the wrapper logged: its arguments without the identity. */
export interface Call {
	args: string[];
	target: string;
	signs: boolean;
}

/**
 * The `codesign` the phase finds first on PATH. It refuses an option that
 * contacts Apple, logs the arguments without the identity, and ends a call
 * that waits longer than `seconds`, such as one that waits for a dialog.
 * No message says "timestamp": `sign_with_retry` would try 40 times.
 * With `team`, a rehearsal reads an ad hoc signature as one of that team, so
 * the phase's last checks run to their end on a copy that no certificate signed.
 */
export function codesignWrapper(
	log: string,
	seconds: number,
	team?: string,
): string {
	const run = `/usr/bin/perl -e 'alarm shift; exec { $ARGV[0] } @ARGV or exit 127' ${seconds} /usr/bin/codesign "$@"`;
	const shown = `${run} 2>&1 | /usr/bin/sed -e 's/^Signature=adhoc$/Signature size=0/' -e 's/^TeamIdentifier=not set$/TeamIdentifier=${team}/'`;
	return `#!/bin/bash
line="" identity=no signs=no stamp=no
for a in "$@"; do
  case "$a" in
    --timestamp=none) stamp=none ;;
    --timestamp* | --check-notarization | --sign=* | -s?*) echo "refused: a codesign option that contacts Apple or hides the identity" >&2; exit 64 ;;
  esac
  if [ "$identity" = yes ]; then a="<identity>"; identity=no; fi
  case "$a" in --sign | -s) identity=yes; signs=yes ;; esac
  line="$line$a"$'\\t'
done
if [ "$signs" = yes ] && [ "$stamp" != none ]; then echo "refused: a signature that may ask Apple for its time" >&2; exit 64; fi
printf '%s\\n' "\${line%$'\\t'}" >> "${log}" || exit 65
${team ? `if [ "$signs" = no ]; then ${shown}; exit "\${PIPESTATUS[0]}"; fi\n` : ""}${run}
status=$?
[ "$status" -ne 142 ] || echo "codesign did not answer in ${seconds} seconds" >&2
exit "$status"
`;
}

/** `mktemp` with no template or with `-t` ignores TMPDIR on macOS; this one keeps every file in the scratch folder. */
export const MKTEMP_WRAPPER = `#!/bin/bash
case "$#/\${1:-}" in
  0/) exec /usr/bin/mktemp "$TMPDIR/tmp.XXXXXXXXXX" ;;
  2/-t) exec /usr/bin/mktemp "$TMPDIR/$2.XXXXXXXXXX" ;;
esac
exec /usr/bin/mktemp "$@"
`;

export function parseCalls(log: string): Call[] {
	return log
		.split("\n")
		.filter((l) => l !== "")
		.map((l) => {
			const args = l.split("\t");
			return {
				args,
				target: args.at(-1) ?? "",
				signs: args.includes("--sign"),
			};
		});
}
