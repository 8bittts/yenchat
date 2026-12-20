// The runtime capture in a disposable guest clone (`_docs/16-rebuild.md` →
// Captures): one clone of the guest baseline per run, holding no other YEN.
//
// A run pushes bun with the committed capture sources and a verify copy
// (com.yenchat.yenverify) made on the host by 18-make-verify-copy.sh, then runs
// `04-capture-runtime.ts --guest` inside the clone. The guest harness sends no
// Apple event: the probe pane, the copy's first, runs the copy's own
// dictionary script for the window count, and the copy ends by SIGTERM to its
// recorded pid. No web, split or link phase runs, and nothing puts a python3
// on the fixture PATH. A last step keeps the Accessibility requests from the
// TCC log, the copy's reload log lines and any Command Line Tools installer,
// as raw lines in the evidence. The stand-in release domain is read before the
// launch and after the run, so the record holds the facts the
// dock-tile-release-domain cause (`lib/runtime-capture-judges.ts`) needs.
// The record goes to `rebuild/captures/guest/` (`lib/guest-capture.ts`), apart
// from the host records. Its `capture.provisional` mark comes from its own
// facts (`withGuestMark`): false only when the clone was deleted and the cause
// explains every run problem, which stay in the record. `--mark` derives the
// mark again for the committed records from their facts, without a run.
//
// Usage:
//   bun scripts/rebuild/102-guest-runtime-capture.ts --run --app reference|candidate
//     [--sessions on] [--entry-shell bash] --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/102-guest-runtime-capture.ts --mark [--forbid <user>,<host>]
//   bun scripts/rebuild/102-guest-runtime-capture.ts [--check] [--forbid <user>,<host>]

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { canonicalJson, machinePrivacyContext } from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { DEFAULT_BASELINE } from "./19-guest-baseline";
import {
	cloneName,
	executeIn,
	preflight,
	pullScratch,
	push,
	step,
} from "./28-guest-run";
import { waitIdle } from "./39-guest-survival";
import { factsDigest, withFactsDigest } from "./lib/capture-digest";
import {
	type CaptureRole,
	GUEST_CAPTURE_DIR,
	guestCapturePath,
	releaseDomainOf,
} from "./lib/guest-capture";
import { requireSafe } from "./lib/guest-remote";
import { identifyScript, RUN_DIR } from "./lib/guest-run";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { withGuestMark } from "./lib/runtime-capture-judges";

const RC = `${RUN_DIR}/rc`;
const APP = `${RC}/apps/YENVerify.app`;
/** The committed sources pushed to the guest: the harness and every module it imports, and the records its run guard reads. */
export const GUEST_TOOL_PATHS = [
	"scripts/rebuild/04-capture-runtime.ts",
	"scripts/rebuild/57-host-bundle.ts",
	"scripts/rebuild/lib",
	"scripts/lib",
	"rebuild/isolation",
	"rebuild/rows/state-isolation.jsonl",
];

export interface GuestMode {
	role: CaptureRole;
	sessionsOn: boolean;
	entryShell: "zsh" | "bash";
}

export interface CaptureStep {
	name: string;
	script: string;
	seconds: number;
}

/** The clone id of one of the four runs. */
export function runIdOf(mode: GuestMode): string {
	if (mode.role === "reference") return "rc-ref";
	if (mode.sessionsOn) return "rc-on";
	return mode.entryShell === "bash" ? "rc-bash" : "rc-off";
}

/**
 * The stand-in release domain's content (`defaults read`, kept raw in the
 * evidence), its plist size and its top-level keys, read before the launch and
 * after the run, so the record shows what the copy wrote there.
 */
const DOMAIN_STATE = `domain_state() {
  f="$HOME/Library/Preferences/com.yenchat.yen.plist"
  if defaults read com.yenchat.yen > "${RC}/domain-$1.txt" 2>&1; then echo "release_domain_$1=present"; else echo "release_domain_$1=absent"; fi
  if [ -e "$f" ]; then echo "release_domain_$1_bytes=$(stat -f %z "$f")"; else echo "release_domain_$1_bytes=none"; fi
  echo "release_domain_$1_keys=$(sed -nE 's/^    "?([^" ][^"=]*[^" =]|[^" =])"? = .*/\\1/p' "${RC}/domain-$1.txt" | sort | paste -s -d, -)"
}
`;

function toolsScript(sha: string): string {
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 tools.tgz | cut -d' ' -f1)" = "${sha}"
rm -rf "${RC}"; mkdir -p "${RC}/tools" "${RC}/apps"
tar -xzf tools.tgz -C "${RC}/tools"
echo "bun=$("${RC}/tools/bun" --version)"
if [ -e /Applications/YEN.app ] || ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
if xcode-select -p > /dev/null 2>&1; then echo "developer_tools=present"; else echo "developer_tools=absent"; fi
${DOMAIN_STATE}domain_state before
echo "marker=rc-tools"
`;
}

function appScript(sha: string): string {
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}"
tar -xzf app.tgz -C "${RC}/apps"
codesign --verify --deep --strict "${APP}"
echo "verify_id=$(defaults read "${APP}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${APP}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${APP}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${APP}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "verify_team=$(codesign -dv "${APP}" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
echo "marker=rc-app"
`;
}

function modeArgs(mode: GuestMode): string {
	return [
		`--role ${mode.role}`,
		mode.sessionsOn ? "--sessions on" : "",
		mode.entryShell === "bash" ? "--entry-shell bash" : "",
	]
		.filter(Boolean)
		.join(" ");
}

/** The capture: 04 in guest mode; its exit, pid and record path are markers, never a reason to stop before the pull. */
function captureScript(mode: GuestMode): string {
	return `mkdir -p "${RC}/work"
date +%s > "${RC}/t0"
cd "${RC}/tools/repo"
"${RC}/tools/bun" scripts/rebuild/04-capture-runtime.ts --guest ${modeArgs(mode)} --copy "${APP}" --work "${RC}/work" > "${RC}/capture.log" 2>&1
echo "capture_exit=$?"
echo "copy_pid=$(sed -n 's/^RAN|runtime-launch|pid=\\([0-9]*\\).*/\\1/p' "${RC}/capture.log" | head -1)"
if [ -s "${RC}/work/capture.json" ]; then cp "${RC}/work/capture.json" "${RUN_DIR}/capture.json"; echo "capture_json=present"; else echo "capture_json=absent"; fi
grep '^FAIL|' "${RC}/capture.log" | head -1 | cut -c1-600 | sed "s|$HOME|\\$HOME|g" | sed 's/^/capture_fail=/'
echo "marker=rc-capture"
`;
}

/**
 * The ride-along facts, read after the copy ended: the TCC log's
 * Accessibility requests (each request's lines by message id, and every line
 * naming the copy's identifier or pid), the copy's SIGUSR2 reload lines, any
 * Command Line Tools installer and any yenverify left. Raw lines stay in the
 * evidence archive.
 */
function logsScript(): string {
	return `cd "${RC}"
${DOMAIN_STATE}domain_state after
pid=$(sed -n 's/^RAN|runtime-launch|pid=\\([0-9]*\\).*/\\1/p' capture.log | head -1)
m=$(( ( $(date +%s) - $(cat t0) ) / 60 + 2 ))
log show --last "\${m}m" --info --style compact --predicate 'subsystem == "com.apple.TCC"' > tcc-all.txt 2> tcc-err.txt
echo "tcc_read_exit=$?"
echo "tcc_lines=$(wc -l < tcc-all.txt | tr -d ' ')"
grep 'kTCCServiceAccessibility' tcc-all.txt > tcc-ax.txt
sed -n 's/.*msgID=\\([0-9.]*\\).*/\\1/p' tcc-ax.txt | sort -u > tcc-ax-ids.txt
: > tcc-ax-msg.txt
while read -r id; do grep -F "msgID=$id," tcc-all.txt >> tcc-ax-msg.txt; done < tcc-ax-ids.txt
awk -v p="pid=\${pid:-none}" 'index($0, "com.yenchat.yenverify") || index($0, p ",") || index($0, p "}") || index($0, p " ")' tcc-all.txt > tcc-copy.txt
echo "tcc_ax_lines=$(wc -l < tcc-ax.txt | tr -d ' ')"
echo "tcc_ax_requests=$(wc -l < tcc-ax-ids.txt | tr -d ' ')"
echo "tcc_copy_lines=$(wc -l < tcc-copy.txt | tr -d ' ')"
echo "tcc_ax_functions=$(sed -n 's/.*function=\\([^,]*\\),.*/\\1/p' tcc-ax-msg.txt | sort -u | paste -s -d, -)"
echo "tcc_ax_requesting=$(sed -n 's/.*requesting={TCCDProcess: identifier=\\([^,]*\\),.*/\\1/p' tcc-ax-msg.txt | sort -u | paste -s -d, -)"
echo "tcc_ax_accessing=$(sed -n 's/.*accessing={TCCDProcess: identifier=\\([^,]*\\),.*/\\1/p' tcc-ax-msg.txt | sort -u | paste -s -d, -)"
log show --last "\${m}m" --info --style compact --predicate 'process == "yenverify"' 2> /dev/null | grep 'reloading configuration in response to SIGUSR2' > reload-log.txt
echo "reload_signal_lines=$(wc -l < reload-log.txt | tr -d ' ')"
echo "clt_installer_processes=$(ps -A -o comm= | grep -c 'Install Command Line Developer Tools')"
echo "yenverify_left=$(ps -A -o comm= | grep -c '/yenverify$')"
tar -czf "${RUN_DIR}/evidence.tgz" capture.log domain-before.txt domain-after.txt tcc-err.txt tcc-ax.txt tcc-ax-ids.txt tcc-ax-msg.txt tcc-copy.txt reload-log.txt work
echo "marker=rc-logs"
`;
}

/** The run's steps after identify and the two pushes. */
export function captureSteps(
	toolsSha: string,
	appSha: string,
	mode: GuestMode,
): CaptureStep[] {
	return [
		{ name: "rc-tools", script: toolsScript(toolsSha), seconds: 300 },
		{ name: "rc-app", script: appScript(appSha), seconds: 300 },
		{ name: "rc-capture", script: captureScript(mode), seconds: 900 },
		{ name: "rc-logs", script: logsScript(), seconds: 300 },
	];
}

function sha256(data: Buffer): string {
	return createHash("sha256").update(data).digest("hex");
}

function mustRun(argv: string[], cwd?: string): void {
	const r = spawnSync(argv[0] as string, argv.slice(1), {
		cwd,
		encoding: "utf8",
	});
	if (r.status !== 0)
		throw new Error(
			`${argv.join(" ")} exited ${r.status}: ${(r.stderr ?? "").slice(-400)}`,
		);
}

/** The tools archive (bun and the committed capture sources) and the copy's archive, built in scratch. */
function archives(
	work: string,
	verify: string,
): { tools: Buffer; app: Buffer } {
	const tools = join(work, "tools");
	const app = join(work, "app");
	mkdirSync(join(tools, "repo"), { recursive: true });
	mkdirSync(app, { recursive: true });
	mustRun(
		[
			"/bin/sh",
			"-c",
			`git archive --format=tar HEAD -- ${GUEST_TOOL_PATHS.join(" ")} | tar -xf - -C "${join(tools, "repo")}"`,
		],
		REPO_ROOT,
	);
	mustRun(["/bin/cp", process.execPath, join(tools, "bun")]);
	mustRun(["/usr/bin/ditto", verify, join(app, "YENVerify.app")]);
	mustRun(["/usr/bin/tar", "-czf", join(work, "tools.tgz"), "-C", tools, "."]);
	mustRun(["/usr/bin/tar", "-czf", join(work, "app.tgz"), "-C", app, "."]);
	return {
		tools: readFileSync(join(work, "tools.tgz")),
		app: readFileSync(join(work, "app.tgz")),
	};
}

/** The commit each app's verify copy must carry: the pinned 1.313 or the signed candidate. */
function expectedCommit(role: CaptureRole): string {
	if (role === "reference") {
		const ref = JSON.parse(
			readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
		) as { app: { info_plist_commit: string } };
		return ref.app.info_plist_commit;
	}
	const signed = JSON.parse(
		readFileSync(
			join(REPO_ROOT, "rebuild/build/candidate/signed.json"),
			"utf8",
		),
	) as { source: { commit: string } };
	return signed.source.commit.slice(0, 7);
}

/** Why a step's markers stop the run before the capture. */
function stopAfter(
	name: string,
	kv: Record<string, string>,
	commit: string,
): string | null {
	if (name === "rc-tools" && kv.yen_before !== "absent")
		return "the clone already holds YEN state";
	if (name !== "rc-app") return null;
	if (kv.verify_id !== "com.yenchat.yenverify")
		return "the pushed copy carries the wrong identifier";
	if (kv.verify_commit !== commit)
		return `the pushed copy carries commit ${kv.verify_commit}, not ${commit}`;
	return null;
}

function modeOf(): GuestMode {
	const role = argValue("--app");
	if (role !== "reference" && role !== "candidate")
		throw new Error("--app reference|candidate");
	const sessions = argValue("--sessions") ?? "off";
	if (sessions !== "on" && sessions !== "off")
		throw new Error("--sessions on|off");
	const shell = argValue("--entry-shell") ?? "zsh";
	if (shell !== "zsh" && shell !== "bash")
		throw new Error("--entry-shell zsh|bash");
	const mode = {
		role,
		sessionsOn: sessions === "on",
		entryShell: shell,
	} as const;
	guestCapturePath(mode.role, mode.sessionsOn, mode.entryShell);
	return mode;
}

function runOne(forbid: string[]): void {
	const mode = modeOf();
	const target = argValue("--ssh") ?? "";
	const verify = argValue("--verify") ?? "";
	if (!existsSync(join(verify, "Contents/MacOS/yenverify")))
		throw new Error(`no verify copy at ${verify}`);
	const runId = runIdOf(mode);
	const clone = cloneName(runId);
	const work = join(checkWorkDir(argValue("--work")), runId);
	mkdirSync(work, { recursive: true });
	const commit = expectedCommit(mode.role);
	const { tools, app } = archives(work, verify);
	const steps = captureSteps(sha256(tools), sha256(app), mode);
	requireSafe(target, DEFAULT_BASELINE);
	requireSafe(target, clone);
	waitIdle(target);
	const hostBefore = preflight(target, DEFAULT_BASELINE, clone);
	const seen: Record<string, Record<string, string>> = {};
	const ran = executeIn(target, DEFAULT_BASELINE, clone, runId, (s) => {
		const id = step(s, target, clone, "identify", identifyScript());
		push(target, clone, tools, "tools.tgz");
		push(target, clone, app, "app.tgz");
		for (const st of steps) {
			seen[st.name] = Object.fromEntries(
				step(s, target, clone, st.name, st.script, st.seconds),
			);
			writeFileSync(join(work, "seen.json"), canonicalJson(seen));
			const stop = stopAfter(st.name, seen[st.name] ?? {}, commit);
			if (stop) throw new Error(stop);
		}
		pullScratch(target, clone, "capture.json", join(work, "capture.json"));
		pullScratch(target, clone, "evidence.tgz", join(work, "evidence.tgz"));
		return { user: id.get("user") ?? "", host: id.get("host") ?? "" };
	});
	if (!existsSync(join(work, "capture.json")))
		throw new Error(
			`the guest capture wrote no record: ${seen["rc-capture"]?.capture_fail ?? "no FAIL line"}; evidence in ${work}`,
		);
	const capture = JSON.parse(
		readFileSync(join(work, "capture.json"), "utf8"),
	) as Record<string, unknown>;
	const record = canonicalJson(
		withFactsDigest(
			withGuestMark(
				{
					...capture,
					guest: {
						baseline: DEFAULT_BASELINE,
						cleanup: ran.after,
						clone: runId,
						copy: {
							commit: seen["rc-app"]?.verify_commit,
							exe_sha256: seen["rc-app"]?.verify_exe_sha256,
							team: seen["rc-app"]?.verify_team,
							version: seen["rc-app"]?.verify_version,
						},
						generator: "scripts/rebuild/102-guest-runtime-capture.ts --run",
						host_before: hostBefore,
						release_domain: releaseDomainOf(seen),
						steps: ran.steps,
					},
				},
				REPO_ROOT,
			),
		),
	);
	const findings = privateTokenFindings(record, {
		privacy: machinePrivacyContext(),
		forbid: [...forbid, ran.result.user, ran.result.host].filter(Boolean),
	});
	const path = guestCapturePath(mode.role, mode.sessionsOn, mode.entryShell);
	if (findings.length > 0) {
		writeFileSync(join(work, "record.json"), record);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	mkdirSync(join(REPO_ROOT, GUEST_CAPTURE_DIR), { recursive: true });
	writeFileSync(join(REPO_ROOT, path), record);
	const logs = seen["rc-logs"] ?? {};
	console.log(
		`RAN|guest-runtime-capture|run=${runId} record=${path} capture_exit=${seen["rc-capture"]?.capture_exit} tcc_ax_requests=${logs.tcc_ax_requests} reload_signal_lines=${logs.reload_signal_lines} clt_installer_processes=${logs.clt_installer_processes} deleted=${ran.after.deleted}`,
	);
}

function guestRecordFiles(): string[] {
	const dir = join(REPO_ROOT, GUEST_CAPTURE_DIR);
	return existsSync(dir)
		? readdirSync(dir)
				.filter((n) => n.endsWith(".json"))
				.sort()
		: [];
}

/** Each committed guest record with its mark derived again from its own facts; the run's facts are unchanged. */
function mark(forbid: string[]): void {
	const dir = join(REPO_ROOT, GUEST_CAPTURE_DIR);
	const files = guestRecordFiles();
	if (files.length === 0) throw new Error(`no guest records in ${dir}`);
	const marks: string[] = [];
	for (const file of files) {
		const record = JSON.parse(readFileSync(join(dir, file), "utf8")) as Record<
			string,
			unknown
		>;
		if (record.facts_sha256 !== factsDigest(record))
			throw new Error(`${file}: facts_sha256 differs from the record`);
		const text = canonicalJson(
			withFactsDigest(withGuestMark(record, REPO_ROOT)),
		);
		const findings = privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		});
		if (findings.length > 0)
			throw new Error(`${file}: ${findings.map((f) => f.problem).join(", ")}`);
		writeFileSync(join(dir, file), text);
		const capture = JSON.parse(text).capture as Record<string, unknown>;
		marks.push(`${file}:provisional=${String(capture.provisional)}`);
	}
	console.log(
		`RAN|guest-runtime-capture|mark records=${files.length} ${marks.join(" ")}`,
	);
}

/** Every committed guest record: its digest, its guest marker, the mark its facts give and no private token. */
function check(forbid: string[]): void {
	const dir = join(REPO_ROOT, GUEST_CAPTURE_DIR);
	const files = guestRecordFiles();
	const problems: string[] = [];
	for (const file of files) {
		const text = readFileSync(join(dir, file), "utf8");
		const record = JSON.parse(text) as Record<string, unknown>;
		const capture = record.capture as Record<string, unknown> | undefined;
		if (record.facts_sha256 !== factsDigest(record))
			problems.push(`${file}: facts_sha256 differs from the record`);
		if (capture?.host !== "guest")
			problems.push(`${file}: capture.host is not guest`);
		const derived = withGuestMark(record, REPO_ROOT).capture;
		if (canonicalJson(derived) !== canonicalJson(capture))
			problems.push(
				`${file}: capture's mark differs from the one its facts give`,
			);
		for (const f of privateTokenFindings(text, {
			privacy: machinePrivacyContext(),
			forbid,
		}))
			problems.push(`${file}: ${f.problem}`);
	}
	for (const p of problems) console.error(`FAIL|guest-runtime-capture|${p}`);
	if (problems.length > 0) process.exit(1);
	console.log(`RAN|guest-runtime-capture|records=${files.length} findings=0`);
}

if (import.meta.main) {
	const forbid = forbidFromArgs();
	if (process.argv.includes("--run")) runOne(forbid);
	else if (process.argv.includes("--mark")) mark(forbid);
	else check(forbid);
}
