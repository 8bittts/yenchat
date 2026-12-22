// The runtime capture in a disposable guest clone (`04-capture-runtime.ts
// --guest`, run by `102-guest-runtime-capture.ts`): where its records live,
// what marks them, and the pane relay that carries the copy's own dictionary
// from its first pane.

export type CaptureRole = "reference" | "candidate";

export const GUEST_CAPTURE_DIR = "rebuild/captures/guest";

/** The harness writes a dictionary script here; the probe pane runs it before its go. */
export const RELAY_REQUEST = "relay-req";

/** The pane's answer: osascript's output, then `relay_exit=<status>`. */
export const RELAY_ANSWER = "relay-ans";

/** The guest record for one run's app and modes. */
export function guestCapturePath(
	role: CaptureRole,
	sessionsOn: boolean,
	entryShell: "zsh" | "bash",
): string {
	if (role === "reference" && (sessionsOn || entryShell !== "zsh"))
		throw new Error("the reference runs only with sessions off and zsh");
	if (sessionsOn && entryShell !== "zsh")
		throw new Error("the bash entry runs only with sessions off");
	const suffix = sessionsOn
		? "-sessions-on"
		: entryShell === "bash"
			? "-bash"
			: "";
	return `${GUEST_CAPTURE_DIR}/${role}-runtime${suffix}.json`;
}

/**
 * The capture block of a guest record. It drops `provisional` only for a run
 * with no run problem; the app's guest isolation record backs the isolation.
 */
export function guestCaptureBlock(
	problems: string[],
	role: CaptureRole,
): Record<string, unknown> {
	return {
		evidence: "executed",
		host: "guest",
		isolation_record: `rebuild/guest/isolation/${role}.json`,
		isolation_proof: `guest: a disposable clone of the guest baseline with no other YEN, deleted after the run (the record's guest block); rebuild/guest/isolation/${role}.json judges the state isolation of this app`,
		kind: "runtime",
		provisional: problems.length > 0,
		run_problems: problems,
		script: "scripts/rebuild/04-capture-runtime.ts --guest",
	};
}

/** The stand-in release domain's plist, relative to the guest home, as the run guard names it. */
export const RELEASE_DOMAIN_PLIST = "Library/Preferences/com.yenchat.yen.plist";

/** One reading of the release domain; null where the run recorded nothing. */
export interface ReleaseDomainFacts {
	state: "present" | "absent" | null;
	bytes: number | null;
	keys: string[] | null;
}

function releaseDomainFacts(
	kv: Record<string, string> | undefined,
	when: "before" | "after",
): ReleaseDomainFacts {
	const state = kv?.[`release_domain_${when}`];
	const bytes = kv?.[`release_domain_${when}_bytes`];
	const keys = kv?.[`release_domain_${when}_keys`];
	return {
		state: state === "present" || state === "absent" ? state : null,
		bytes: bytes !== undefined && /^\d+$/.test(bytes) ? Number(bytes) : null,
		keys: keys === undefined ? null : keys.split(",").filter(Boolean),
	};
}

/**
 * The release domain before the launch (the `rc-tools` step) and after the run
 * (the `rc-logs` step), from the runner's markers.
 */
export function releaseDomainOf(seen: Record<string, Record<string, string>>): {
	before: ReleaseDomainFacts;
	after: ReleaseDomainFacts;
} {
	return {
		before: releaseDomainFacts(seen["rc-tools"], "before"),
		after: releaseDomainFacts(seen["rc-logs"], "after"),
	};
}

/** The record with the run guard's changed paths listed beside their count. */
export function withChangedPaths(
	record: Record<string, unknown>,
	changed: string[],
): Record<string, unknown> {
	const state = (record.operator_state ?? {}) as Record<string, unknown>;
	return { ...record, operator_state: { ...state, changed: [...changed] } };
}

/** The pane's answer: the status from its last line, null when the line is missing. */
export function parseRelayAnswer(text: string): {
	status: number | null;
	stdout: string;
} {
	const lines = text.replace(/\n$/, "").split("\n");
	const last = /^relay_exit=(\d+)$/.exec(lines.at(-1) ?? "");
	if (!last) return { status: null, stdout: text.trim() };
	return {
		status: Number(last[1]),
		stdout: lines.slice(0, -1).join("\n").trim(),
	};
}

/** Why these arguments cannot run a capture; null when they can. */
export function captureArgsRefusal(argv: string[]): string | null {
	if (!argv.includes("--guest"))
		return "a capture runs only in a guest clone: --guest (102-guest-runtime-capture.ts)";
	const value = (name: string) => {
		const at = argv.indexOf(name);
		return at >= 0 ? argv[at + 1] : undefined;
	};
	if (!value("--copy")) return "--guest needs --copy <YENVerify.app>";
	const role = value("--role");
	return role === "reference" || role === "candidate"
		? null
		: "--guest needs --role reference|candidate";
}
