import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { factsDigest } from "./capture-digest";
import { matchesCaptureCommit } from "./capture-input";
import { VERIFY_DOMAIN } from "./capture-safety";
import {
	CAPTURE_FILES,
	captureHygiene,
	type RuntimeCapture,
} from "./runtime-capture-judges";
import { readReceipt } from "./signed-candidate";

type Capture = RuntimeCapture &
	Record<string, unknown> & {
		facts_sha256: string;
		copy: { source: { yen_commit: string; manifest_sha256: string } };
		guest: {
			clone: string;
			copy: { commit: string; version: string; exe_sha256: string };
			steps: { name: string; markers: Record<string, string> }[];
		};
	};

function step(r: Capture, name: string) {
	const hits = r.guest?.steps?.filter((s) => s.name === name);
	if (hits?.length === 1 && hits[0]?.markers?.marker === name)
		return hits[0].markers;
	return undefined;
}

function isolated(r: Capture) {
	return (
		step(r, "rc-tools")?.yen_before === "absent" &&
		step(r, "rc-logs")?.yenverify_left === "0"
	);
}

function stepsMatch(r: Capture) {
	const app = step(r, "rc-app");
	const capture = step(r, "rc-capture");
	const copy = r.guest?.copy;
	return (
		capture?.capture_exit === "0" &&
		capture.capture_json === "present" &&
		app?.verify_id === VERIFY_DOMAIN &&
		r.copy?.bundle_identifier === VERIFY_DOMAIN &&
		app.verify_commit === copy?.commit &&
		!!copy?.version &&
		app.verify_version === copy.version &&
		app.verify_exe_sha256 === copy?.exe_sha256
	);
}

function modeMatches(r: Capture, path: string) {
	const on = path.endsWith("-sessions-on.json");
	const bash = path.endsWith("-bash.json");
	return (
		r.guest?.clone === (on ? "rc-on" : bash ? "rc-bash" : "rc-off") &&
		r.fixture?.entry_shell?.startsWith(bash ? "bash:" : "zsh:") &&
		r.fixture?.persistent_sessions?.startsWith(on ? "on:" : "off:")
	);
}

function completed(r: Capture) {
	return (
		r.capture?.host === "guest" &&
		r.capture.provisional === false &&
		Array.isArray(r.capture.run_problems) &&
		r.capture.run_problems.length === 0 &&
		r.guest?.cleanup?.deleted === true
	);
}

function findings(r: Capture, path: string, commit: string): string[] {
	const out = captureHygiene(r);
	if (!isolated(r))
		out.push("the guest steps do not confirm isolation and cleanup");
	if (r.facts_sha256 !== factsDigest(r))
		out.push("facts_sha256 differs from the record");
	if (!modeMatches(r, path))
		out.push("wrong clone, entry shell or session setting");
	if (!completed(r)) out.push("the capture is not a completed guest run");
	if (!stepsMatch(r))
		out.push("the guest steps do not confirm the app and completed capture");
	const made = r.guest?.copy?.commit;
	if (made !== r.copy?.source?.yen_commit)
		out.push("the app and guest report different commits");
	if (!matchesCaptureCommit(made, commit))
		out.push(`the copy carries commit ${made}, not ${commit.slice(0, 7)}`);
	return out;
}

export function guestCaptures(root: string) {
	const commit = readReceipt(root).source.commit;
	const copies = new Set<string>();
	const records = CAPTURE_FILES.map((path) => {
		const file = join(root, path);
		if (!existsSync(file))
			return { path, problems: [`${path} does not exist`] };
		const text = readFileSync(file, "utf8");
		const record = JSON.parse(text) as Capture;
		const problems = findings(record, path, commit);
		const exe = record.guest?.copy?.exe_sha256;
		const manifest = record.copy?.source?.manifest_sha256;
		if (!/^[0-9a-f]{64}$/.test(exe) || !/^[0-9a-f]{64}$/.test(manifest))
			problems.push("missing or malformed verify-copy digest");
		copies.add(`${exe}:${manifest}`);
		return { path, record, problems };
	});
	if (copies.size > 1) {
		for (const row of records)
			row.problems.push("the captures are from different verify copies");
	}
	return records;
}
