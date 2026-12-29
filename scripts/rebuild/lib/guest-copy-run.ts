// One guest run of a verify copy (com.yenchat.yenverify, made on this Mac by
// 18-make-verify-copy.sh), as 102, 104, 105 and 106 share it: the copy is
// checked and packed here before the guest host is asked for anything, then
// pushed into one clone of the guest baseline, where the run's steps follow.

import {
	existsSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { DEFAULT_BASELINE } from "../19-guest-baseline";
import {
	cloneName,
	executeIn,
	preflight,
	push,
	type Step,
	step,
	waitIdle,
} from "../28-guest-run";
import { assertVerifyCopy, matchesCaptureCommit } from "./capture-input";
import { guestNames, requiredForbid } from "./guest-record";
import { requireSafe } from "./guest-remote";
import { type GuestStep, identifyScript, VERIFY_COPY } from "./guest-run";
import { argValue, checkWorkDir, mustRun, plistValue } from "./host";

/** What a run needs on this Mac; every value is checked and the copy is packed. */
export interface CopyInput {
	run: string;
	target: string;
	clone: string;
	scratch: string;
	/** The names `--forbid` gives. */
	forbid: string[];
	/** The YENCommit the copy carries. */
	commit: string;
	app: Buffer;
	sha256: string;
}

/** Check the command line and the copy, which must carry `commit`, and pack the copy. */
export function copyInput(run: string, commit: string): CopyInput {
	const forbid = requiredForbid();
	const target = argValue("--ssh") ?? "";
	const clone = cloneName(run);
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	const verify = argValue("--verify") ?? "";
	if (!existsSync(verify)) throw new Error(`no verify copy at ${verify}`);
	assertVerifyCopy(verify);
	const bundle = realpathSync(verify);
	if (basename(bundle) !== VERIFY_COPY)
		throw new Error(`the verify copy must be named ${VERIFY_COPY}`);
	const carries = plistValue(verify, "YENCommit");
	if (carries !== commit && !matchesCaptureCommit(carries, commit))
		throw new Error(`the verify copy is of commit ${carries}, not ${commit}`);
	const scratch = join(checkWorkDir(argValue("--work")), run);
	mkdirSync(scratch, { recursive: true });
	const tgz = join(scratch, "app.tgz");
	mustRun("/usr/bin/tar", ["-czf", tgz, "-C", dirname(bundle), VERIFY_COPY]);
	const app = readFileSync(tgz);
	return {
		run,
		target,
		clone,
		scratch,
		forbid,
		commit: carries,
		app,
		sha256: sha256(app),
	};
}

/** What each step printed, and what the record says of the copy and the clone. */
export interface CopyRun {
	seen: Record<string, Record<string, string>>;
	copy: { commit: string; version: string; exe_sha256: string };
	/** Every name the record must not hold. */
	names: string[];
	cleanup: Record<string, unknown>;
	hostBefore: Record<string, number>;
	steps: Step[];
}

/** Why the step's answers end the run: YEN state from before, or another copy than the one packed here. */
function refusal(
	prefix: string,
	name: string,
	kv: Record<string, string>,
	commit: string,
): string | null {
	if (name === `${prefix}-tools` && kv.yen_before !== "absent")
		return "the clone already holds YEN state";
	if (name !== `${prefix}-app`) return null;
	if (kv.verify_id !== "com.yenchat.yenverify")
		return "the pushed copy carries the wrong identifier";
	return kv.verify_commit === commit
		? null
		: `the pushed copy carries commit ${kv.verify_commit}, not ${commit}`;
}

/**
 * Run the steps in one clone. `<prefix>-tools` and `<prefix>-app` are the names
 * of the steps that prepare the clone and unpack the copy; `more` are archives
 * the steps need beside it, and `fetch` reads files before the clone goes.
 */
export function runCopy(
	input: CopyInput,
	prefix: string,
	steps: GuestStep[],
	more: Record<string, Buffer> = {},
	fetch?: (seen: CopyRun["seen"]) => void,
): CopyRun {
	const { run, target, clone, scratch } = input;
	waitIdle(target);
	const hostBefore = preflight(target, DEFAULT_BASELINE, clone);
	const seen: CopyRun["seen"] = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, run, (s) => {
		const names = guestNames(
			step(s, target, clone, "identify", identifyScript()),
		);
		for (const [name, data] of Object.entries({
			...more,
			"app.tgz": input.app,
		}))
			push(target, clone, data, name);
		for (const st of steps) {
			const kv = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			seen[st.name] = kv;
			writeFileSync(join(scratch, "seen.json"), canonicalJson(seen));
			const stop = refusal(prefix, st.name, kv, input.commit);
			if (stop) throw new Error(stop);
		}
		fetch?.(seen);
		return names;
	});
	const app = seen[`${prefix}-app`] ?? {};
	return {
		seen,
		copy: {
			commit: app.verify_commit ?? "",
			version: app.verify_version ?? "",
			exe_sha256: app.verify_exe_sha256 ?? "",
		},
		names: [...input.forbid, ...ran.result],
		cleanup: ran.after,
		hostBefore,
		steps: ran.steps,
	};
}

/** The record's guest block. */
export const guestBlock = (ran: CopyRun, generator: string) => ({
	baseline: DEFAULT_BASELINE,
	cleanup: ran.cleanup,
	generator: `scripts/rebuild/${generator} --run`,
});
