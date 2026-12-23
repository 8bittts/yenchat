export interface HandRun {
	day: string;
	log_sha256: string;
	receipt: string[];
}

const checks: Record<string, { target: string; results: RegExp[] }> = {
	"scripts/manual/12-check-recent-crashes.sh": {
		target: "installed",
		results: [
			/^Scanned \d+ \.ips and \d+ \.yencrash file\(s\) from the last ([1-9]\d*) days$/,
			/^✓ No new YEN crash reports found \(last ([1-9]\d*) days\)$/,
		],
	},
	"scripts/manual/15-verify-applescript.sh": {
		target: "verify",
		results: [
			/^App: YENVerify\.app$/,
			/^OK: Allowlisted perform action succeeded \(equalize_splits\)$/,
			/^OK: Blocked perform action failed closed with explicit allowlist error$/,
			/^AppleScript verification passed\.$/,
		],
	},
	"scripts/manual/17-verify-sparkle-delta-dryrun.sh": {
		target: "published",
		results: [
			/^Delta source: yen-(?!([0-9]+)\.dmg -> yen-\1\.dmg$)\d+\.dmg -> yen-\d+\.dmg$/,
			/^Byte-identical reconstruction confirmed$/,
			/^PASS — delta computed, signed, applied, byte-identical, codesign\+Gatekeeper OK, XML valid\.$/,
		],
	},
	"scripts/manual/38-check-update-menu.sh": {
		target: "verify",
		results: [
			/^A found update opened Settings on General with the Updates section and no sheet\.$/,
		],
	},
	"scripts/native/01-macos-smoke.sh": {
		target: "checkout",
		results: [
			/^RAN\|native-fast\|executed=([1-9]\d*)$/,
			/^RECEIPT gate=native-fast executed=([1-9]\d*) result=PASS$/,
		],
	},
	"scripts/native/02-dictation-live-matrix.sh": {
		target: "candidate",
		results: [
			/^Sessions: ([1-9]\d*)$/,
			/^Summary: OK=([1-9]\d*) CHECK=0 FAIL=0 terminal_outcomes=[1-9]\d*$/,
			/^STRUCTURAL: OK$/,
			/^MATRIX\|cases=1,2,3,4,5,6,7\|targets=A,B,C,D,E\|result=PASS$/,
		],
	},
	"scripts/rebuild/129-render-compare.ts": {
		target: "candidate",
		results: [/^RAN\|render-compare\|result=equal captures=5$/],
	},
};

const digest = /^[a-f0-9]{64}$/;
const resultLine =
	/^(?:RAN\||RECEIPT |STRUCTURAL:|Summary: OK=|Sessions:|MATRIX\||Delta source:|App: |AppleScript verification |Scanned \d+ \.ips|✓ No new YEN crash reports)/;
const rejected =
	/^(?:HAND\||exit=|DIFFERENT\||\[?(?:SKIP(?:PED)?(?! \d+ previously triaged crash report\(s\)$)|ERROR|FAIL(?:ED)?)\b|X:|! New YEN crash reports)|\bresult=FAIL\b/i;

// Only retain public result lines. Raw logs may include paths and dictation data.
export function runReceipt(
	command: string,
	image: string,
	lines: string[],
): string[] | null {
	const check = Object.hasOwn(checks, command) ? checks[command] : undefined;
	if (!check || !digest.test(image)) return null;
	const header = `HAND|${command}|image_sha256=${image}|target=${check.target}`;
	if (lines[0] !== header || lines.at(-1) !== "exit=0") return null;
	const body = lines
		.slice(1, -1)
		.map((line) =>
			line.trim().replace(/^App: \/.*\/YENVerify\.app$/, "App: YENVerify.app"),
		);
	if (body.some((line) => rejected.test(line))) return null;
	const results = Object.values(checks).flatMap((rule) => rule.results);
	const evidence = body.filter(
		(line) =>
			resultLine.test(line) || results.some((pattern) => pattern.test(line)),
	);
	if (evidence.length !== check.results.length) return null;
	const counts = new Set<string>();
	for (const [index, pattern] of check.results.entries()) {
		const match = pattern.exec(evidence[index] ?? "");
		if (!match) return null;
		if (match[1]) counts.add(match[1]);
	}
	return counts.size > 1 ? null : [header, ...evidence, "exit=0"];
}

export function uniqueRun(
	ran: Record<string, HandRun>,
	hash: string,
	except?: string,
): boolean {
	return (
		digest.test(hash) &&
		!Object.entries(ran).some(
			([name, entry]) => name !== except && entry?.log_sha256 === hash,
		)
	);
}
