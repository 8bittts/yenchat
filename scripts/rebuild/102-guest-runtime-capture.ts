// The runtime capture in a disposable guest clone (`_docs/16-rebuild.md` →
// Captures): one clone of the guest baseline per run, holding no other YEN.
//
// A run pushes bun with the committed capture sources and a verify copy
// (com.yenchat.yenverify) made on the host by 18-make-verify-copy.sh, then runs
// `04-capture-runtime.ts --guest` inside the clone. The guest harness sends no
// Apple event: the probe pane, the copy's first, runs the copy's own
// dictionary script for the window count, and the copy ends by SIGTERM to its
// recorded pid. A last step keeps the Accessibility requests from the
// TCC log, the copy's reload log lines and any Command Line Tools installer,
// as raw lines in the evidence. The record goes to `rebuild/captures/guest/`
// (`lib/guest-capture.ts`). It is provisional unless the run had no problem and
// its clone was deleted (`withGuestMark`).
//
// Usage:
//   bun scripts/rebuild/102-guest-runtime-capture.ts --run --app reference|candidate
//     [--sessions on] [--entry-shell bash] --ssh <target> --work <scratch dir>
//     --forbid <user>,<host> --verify <YENVerify.app>
//   bun scripts/rebuild/102-guest-runtime-capture.ts [--check] [--forbid <user>,<host>]

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "./17-guest-evaluation";
import { pullScratch } from "./28-guest-run";
import { factsDigest, withFactsDigest } from "./lib/capture-digest";
import {
	type CaptureRole,
	GUEST_CAPTURE_DIR,
	guestCapturePath,
} from "./lib/guest-capture";
import { copyInput, guestBlock, runCopy } from "./lib/guest-copy-run";
import { writeGuestRecord } from "./lib/guest-record";
import {
	copyAppStep,
	type GuestStep,
	RUN_DIR,
	VERIFY_COPY,
} from "./lib/guest-run";
import { signedCommit } from "./lib/guest-run-family";
import { argValue, freshDir, mustRun, REPO_ROOT } from "./lib/host";
import { replyFindings, replyPairFindings } from "./lib/query-replies";
import {
	loadRuntimeCapture,
	type RuntimeCapture,
	withGuestMark,
} from "./lib/runtime-capture-judges";

const RC = `${RUN_DIR}/rc`;
const APP = `${RC}/apps/${VERIFY_COPY}`;
/** The committed sources pushed to the guest: the harness and every module it imports. */
export const GUEST_TOOL_PATHS = [
	"scripts/rebuild/04-capture-runtime.ts",
	"scripts/rebuild/lib",
	"scripts/lib",
];

export interface GuestMode {
	role: CaptureRole;
	sessionsOn: boolean;
	entryShell: "zsh" | "bash";
}

/** The clone id of one of the four runs. */
export function runIdOf(mode: GuestMode): string {
	if (mode.role === "reference") return "rc-ref";
	if (mode.sessionsOn) return "rc-on";
	return mode.entryShell === "bash" ? "rc-bash" : "rc-off";
}

function toolsScript(sha: string): string {
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 tools.tgz | cut -d' ' -f1)" = "${sha}"
rm -rf "${RC}"; mkdir -p "${RC}/tools" "${RC}/apps"
tar -xzf tools.tgz -C "${RC}/tools"
echo "bun=$("${RC}/tools/bun" --version)"
if [ -e /Applications/YEN.app ] || ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
if xcode-select -p > /dev/null 2>&1; then echo "developer_tools=present"; else echo "developer_tools=absent"; fi
echo "marker=rc-tools"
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
tar -czf "${RUN_DIR}/evidence.tgz" capture.log tcc-err.txt tcc-ax.txt tcc-ax-ids.txt tcc-ax-msg.txt tcc-copy.txt reload-log.txt work
echo "marker=rc-logs"
`;
}

/** The run's steps after identify and the two pushes. */
export function captureSteps(
	toolsSha: string,
	appSha: string,
	mode: GuestMode,
): GuestStep[] {
	return [
		{ name: "rc-tools", script: toolsScript(toolsSha), seconds: 300 },
		copyAppStep("rc", RC, appSha),
		{ name: "rc-capture", script: captureScript(mode), seconds: 900 },
		{ name: "rc-logs", script: logsScript(), seconds: 300 },
	];
}

/** The tools archive: bun and the committed capture sources. */
function toolsArchive(scratch: string): Buffer {
	const tools = freshDir(scratch, "tools");
	const sources = join(tools, "repo.tar");
	mustRun("git", [
		"archive",
		"--format=tar",
		`--output=${sources}`,
		"HEAD",
		"--",
		...GUEST_TOOL_PATHS,
	]);
	const root = join(tools, "root");
	mustRun("/bin/mkdir", ["-p", join(root, "repo")]);
	mustRun("/usr/bin/tar", ["-xf", sources, "-C", join(root, "repo")]);
	mustRun("/bin/cp", [process.execPath, join(root, "bun")]);
	const tgz = join(tools, "tools.tgz");
	mustRun("/usr/bin/tar", ["-czf", tgz, "-C", root, "."]);
	return readFileSync(tgz);
}

/** The commit each app's verify copy must carry: the pinned 1.313 or the signed candidate. */
function expectedCommit(role: CaptureRole): string {
	if (role === "reference") {
		const ref = JSON.parse(
			readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
		) as { app: { info_plist_commit: string } };
		return ref.app.info_plist_commit;
	}
	return signedCommit();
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

function runOne(): void {
	const mode = modeOf();
	const runId = runIdOf(mode);
	const input = copyInput(runId, expectedCommit(mode.role));
	const { target, clone, scratch } = input;
	const tools = toolsArchive(scratch);
	const path = join(scratch, "capture.json");
	const ran = runCopy(
		input,
		"rc",
		captureSteps(sha256(tools), input.sha256, mode),
		{ "tools.tgz": tools },
		(seen) => {
			pullScratch(target, clone, "evidence.tgz", join(scratch, "evidence.tgz"));
			const said = seen["rc-capture"] ?? {};
			if (said.capture_json !== "present")
				throw new Error(
					`the guest capture wrote no record: ${said.capture_fail ?? "no FAIL line"}; evidence in ${scratch}`,
				);
			pullScratch(target, clone, "capture.json", path);
		},
	);
	const capture = JSON.parse(readFileSync(path, "utf8")) as Record<
		string,
		unknown
	>;
	const record = canonicalJson(
		withFactsDigest(
			withGuestMark({
				...capture,
				guest: {
					...guestBlock(ran, "102-guest-runtime-capture.ts"),
					clone: runId,
					copy: ran.copy,
					host_before: ran.hostBefore,
					steps: ran.steps,
				},
			}),
		),
	);
	const file = guestCapturePath(mode.role, mode.sessionsOn, mode.entryShell);
	writeGuestRecord(file, record, ran.names, scratch);
	const logs = ran.seen["rc-logs"] ?? {};
	const replies =
		mode.entryShell === "zsh"
			? replyFindings((capture as unknown as RuntimeCapture).shell.replies)
			: [];
	for (const f of replies) console.log(`FINDING|guest-runtime-capture|${f}`);
	console.log(
		`RAN|guest-runtime-capture|run=${runId} record=${file} capture_exit=${ran.seen["rc-capture"]?.capture_exit} tcc_ax_requests=${logs.tcc_ax_requests} reload_signal_lines=${logs.reload_signal_lines} clt_installer_processes=${logs.clt_installer_processes} findings=${replies.length} deleted=${ran.cleanup.deleted}`,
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

/** What the candidate's 2 zsh captures, with sessions off and on, say of its query replies. */
export function candidateReplyFindings(root: string): string[] {
	const [off, on] = [false, true].map((sessionsOn) =>
		loadRuntimeCapture(root, guestCapturePath("candidate", sessionsOn, "zsh")),
	) as [RuntimeCapture, RuntimeCapture];
	return replyPairFindings(off, on);
}

/**
 * Every committed guest record: its digest, its guest marker, the mark its facts
 * give and no private token; then the candidate's query replies.
 */
function check(forbid: string[]): void {
	const dir = join(REPO_ROOT, GUEST_CAPTURE_DIR);
	const files = guestRecordFiles();
	const problems = candidateReplyFindings(REPO_ROOT);
	for (const file of files) {
		const text = readFileSync(join(dir, file), "utf8");
		const record = JSON.parse(text) as Record<string, unknown>;
		const capture = record.capture as Record<string, unknown> | undefined;
		if (record.facts_sha256 !== factsDigest(record))
			problems.push(`${file}: facts_sha256 differs from the record`);
		if (capture?.host !== "guest")
			problems.push(`${file}: capture.host is not guest`);
		const derived = withGuestMark(record).capture;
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
	if (process.argv.includes("--run")) runOne();
	else check(forbidFromArgs());
}
