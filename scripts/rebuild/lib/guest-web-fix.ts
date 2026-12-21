// The `yen web` fix in a disposable guest clone without the Command Line Tools
// (`_docs/16-rebuild.md` → The yen web fix in the guest). In such a guest
// /usr/bin/python3 is the developer-tools stub: it asks to install the tools,
// which starts the "Install Command Line Developer Tools" window, and exits 1.
// The candidate's CLI reads the app's answer with /usr/bin/plutil and deletes
// the answer file after every answer; 1.313's CLI reads it with python3 under
// `set -e`, so there it ends before it deletes the file.
//
// The candidate run pushes a verify copy (com.yenchat.yenverify) made on the
// host by 18-make-verify-copy.sh; the control installs the pinned 1.313 DMG,
// whose CLI posts with no target and so reaches every YEN, which is safe only
// because the clone holds no other YEN and is deleted after the run. Both runs
// write the same config (`shell-integration = none`, so 1.313's first-prompt
// detect cannot start python3) and the same job. The app starts by `open -a`;
// at its first prompt the pane's zsh runs the job once: a quiet window, then
// the bundled CLI's `web status`, `web open <loopback URL>`, `web status` and
// `web back --split`, which the app rejects because no split is open. The SSH
// side polls the process table every 0.1 s from before the launch to after
// the job, then reads libxcselect's install requests from the unified log.
// Nothing answers a prompt, sends an Apple event, clicks or types; the app
// ends by SIGTERM to its recorded pid.

import { RUN_DIR, SHIM_NAMES, TRIGGERS_PL, XCSELECT_PL } from "./guest-run";

export const WF_DIR = `${RUN_DIR}/wf`;
export const WF_RECORDS = "rebuild/guest/web-fix";
/** The window the stub starts; also the process name the poll watches. */
export const INSTALLER = "Install Command Line Developer Tools";
/** A loopback HTTP URL the browser policy loads; nothing listens on port 9, so no page and no network request leave the guest. */
export const WF_URL = "http://127.0.0.1:9/yen-web-fix";

const CANDIDATE_APP = `${WF_DIR}/apps/YENVerify.app`;
const RELEASE_APP = "/Applications/YEN.app";

export interface WebFixRun {
	control: boolean;
	app: string;
	/** The app's process name, for pgrep -x. */
	exe: string;
	domain: string;
	/** The executable the CLI names as its target; 1.313 names none. */
	target: string;
}

export const WF_RUNS: Record<string, WebFixRun> = {
	"wf-candidate": {
		control: false,
		app: CANDIDATE_APP,
		exe: "yenverify",
		domain: "com.yenchat.yenverify",
		target: `${CANDIDATE_APP}/Contents/MacOS/yenverify`,
	},
	"wf-control": {
		control: true,
		app: RELEASE_APP,
		exe: "yen",
		domain: "com.yenchat.yen",
		target: "",
	},
};

/** The job's commands, in order: a name, then the arguments after `yen web`. */
export const WF_COMMANDS: { name: string; args: string }[] = [
	{ name: "status-before", args: "status" },
	{ name: "open", args: `open ${WF_URL}` },
	{ name: "status-after", args: "status" },
	{ name: "rejected", args: "back --split" },
];

/** The documented answers (`_docs/15-browser.md` → `yen web`, BrowserCommandService). */
export const WF_ANSWERS = {
	closed: "window=closed split=closed",
	open: "window=open split=closed",
	opened: "Browser window opened.",
	rejected: "yen web: No browser split is open for back.",
} as const;

export const WF_FACTS = [
	"status-answers",
	"open-answers",
	"rejected-answers",
	"no-answer-file-left",
	"no-install-window",
] as const;

/** The poll must have at least this many samples (0.1 s apart) for its silence to count. */
export const WF_MIN_SAMPLES = 100;

export interface WebFixTiming {
	quiet: number;
	gap: number;
	after: number;
}
export const WF_TIMING: WebFixTiming = { quiet: 10, gap: 2, after: 10 };

/** The longest one CLI command may run before SIGALRM ends it (exit 142). */
const COMMAND_LIMIT = 30;

const CONFIG = [
	"shell-integration = none",
	"window-save-state = never",
	"confirm-close-surface = false",
];

const STOP = `stop() { : > "${WF_DIR}/out/poll-stop" 2> /dev/null; echo "stopped=$1"; exit 1; }
`;

const heredoc = (path: string, text: string, tag: string) => {
	if (text.split("\n").includes(tag)) throw new Error("unsafe file text");
	return `cat > "${path}" <<'${tag}'\n${text.replace(/\n$/, "")}\n${tag}\n`;
};

const SAFE_PATH = /^\/[A-Za-z0-9_./ -]+$/;

/**
 * The job the pane's shell runs once at its first prompt: the pane's own
 * facts, a quiet window, then each command through the app's bundled CLI with
 * its exit, its times and the count of answer files in /tmp after it.
 * `tmp` and `dir` are parameters so a test can run the job in scratch folders.
 */
export function webJob(
	cli: string,
	timing: Pick<WebFixTiming, "quiet" | "gap"> = WF_TIMING,
	dir = WF_DIR,
	tmp = "/private/tmp",
): string {
	for (const p of [cli, dir, tmp])
		if (!SAFE_PATH.test(p)) throw new Error(`unsafe path ${p}`);
	const runs = WF_COMMANDS.map((c) => `run ${c.name} ${c.args}`).join("\n");
	return `O="${dir}/out"
T="${tmp}"
Y="${cli}"
now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }
answers() { ls "$T" | grep -c '^yen-web-command\\.' || true; }
{
  echo "pane_ran=yes"
  echo "pane_python3=$(command -v python3 || echo none)"
  if [ -n "$YEN_SURFACE_ID" ]; then echo "pane_surface=set"; else echo "pane_surface=unset"; fi
} > "$O/pane.txt"
sleep ${timing.quiet}
run() {
  n=$1; shift
  s=$(now)
  perl -e 'alarm shift; exec @ARGV' ${COMMAND_LIMIT} "$Y" web "$@" > "$O/$n.out" 2> "$O/$n.err" < /dev/null
  rc=$?
  e=$(now)
  printf '%s|%s|%s|%s|%s\\n' "$n" "$rc" "$s" "$e" "$(answers)" >> "$O/cmds.txt"
  sleep ${timing.gap}
}
${runs}
now > "$O/web-done"
`;
}

/** `.zshrc`: at the first prompt, in whichever pane gets there first, run the job once. */
export function zshrc(dir = WF_DIR): string {
	if (!SAFE_PATH.test(dir)) throw new Error("unsafe path");
	return `_wf_once() {
  precmd_functions=(\${precmd_functions:#_wf_once})
  mkdir "${dir}/out/pane-lock" 2> /dev/null || return 0
  /bin/sh "${dir}/job/web.sh" > "${dir}/out/web-run.txt" 2>&1
}
typeset -ga precmd_functions
precmd_functions+=(_wf_once)
`;
}

/**
 * Print each command's markers from the job's files: its exit, its start and
 * end in seconds from `$t0`, the answer files left after it, and the first
 * lines of its output and error. Needs `O` and `t0` set.
 */
export const COMMAND_MARKERS = `if [ -f "$O/cmds.txt" ]; then echo "commands=$(wc -l < "$O/cmds.txt" | tr -d ' ')"; else echo "commands=0"; fi
while IFS='|' read -r n rc s e left; do
  [ -n "$n" ] || continue
  echo "cmd_\${n}_exit=$rc"
  echo "cmd_\${n}_start=$(perl -e "printf '%.1f', $s - $t0")"
  echo "cmd_\${n}_end=$(perl -e "printf '%.1f', $e - $t0")"
  echo "cmd_\${n}_left=$left"
  echo "cmd_\${n}_out1=$(sed -n 1p "$O/$n.out" | cut -c1-200)"
  echo "cmd_\${n}_out2=$(sed -n 2p "$O/$n.out" | cut -c1-200)"
  echo "cmd_\${n}_out_lines=$(wc -l < "$O/$n.out" | tr -d ' ')"
  echo "cmd_\${n}_err1=$(sed -n 1p "$O/$n.err" | cut -c1-200)"
  echo "cmd_\${n}_err_lines=$(wc -l < "$O/$n.err" | tr -d ' ')"
done < "$O/cmds.txt"
`;

/** Before anything is installed: the clean clone, the stub facts read without running a shim, the config and the job. */
function toolsScript(plan: WebFixRun): string {
	const cli = `${plan.app}/Contents/Resources/bin/yen`;
	const C = `$HOME/Library/Application Support/${plan.domain}`;
	const digest = (name: string) =>
		`$(shasum -a 256 /usr/bin/${name} 2> /dev/null | cut -d' ' -f1)`;
	return `${STOP}mkdir -p "${WF_DIR}/out" "${WF_DIR}/job" "${WF_DIR}/apps" || stop no-run-folder
[ -e "$HOME/.zshrc" ] && stop zshrc-present
[ -e "$HOME/.zshenv" ] && stop zshenv-present
if [ -e "${RELEASE_APP}" ] || ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; stop yen-present; fi
echo "yen_before=absent"
if xcode-select -p > /dev/null 2>&1; then echo "developer_tools=present"; else echo "developer_tools=absent"; fi
if [ -L /var/db/xcode_select_link ] || [ -x /Library/Developer/CommandLineTools/usr/bin/python3 ] || [ -x /Applications/Xcode.app/Contents/Developer/usr/bin/python3 ]; then echo "real_python=present"; else echo "real_python=absent"; fi
shim=${digest("git")}
[ -n "$shim" ] || stop no-git-file
n=0
for t in git python3 pip3 swift clang make; do [ "$(shasum -a 256 /usr/bin/$t 2> /dev/null | cut -d' ' -f1)" = "$shim" ] && n=$((n+1)); done
echo "shims_named=$n"
py=${digest("python3")}
pl=${digest("plutil")}
os=${digest("osascript")}
if [ "$py" = "$shim" ]; then echo "python3_shim=yes"; else echo "python3_shim=no"; fi
if [ -n "$pl" ] && [ "$pl" != "$shim" ]; then echo "plutil_shim=no"; else echo "plutil_shim=yes"; fi
if [ -n "$os" ] && [ "$os" != "$shim" ]; then echo "osascript_shim=no"; else echo "osascript_shim=yes"; fi
echo "python3_path=$(command -v python3 || echo none)"
echo "answers_before=$(ls /private/tmp | grep -c '^yen-web-command\\.' || true)"
echo "installer_before=$(ps -axww -o comm= | grep -c '${INSTALLER}' || true)"
mkdir -p "${C}" || stop no-config-folder
${CONFIG.map((l) => `printf '%s\\n' '${l}' >> "${C}/config.yen"`).join("\n")}
defaults write ${plan.domain} SUEnableAutomaticChecks -bool false || stop defaults
defaults write ${plan.domain} com.yenchat.yen.persistentSessions -bool false || stop defaults
echo "config_lines=$(wc -l < "${C}/config.yen" | tr -d ' ')"
${heredoc("$HOME/.zshrc", zshrc(), "YEN_WF_FILE")}${heredoc(`${WF_DIR}/job/web.sh`, webJob(cli), "YEN_WF_FILE")}/bin/zsh -n "$HOME/.zshrc" || stop zshrc-syntax
/bin/sh -n "${WF_DIR}/job/web.sh" || stop job-syntax
echo "marker=wf-tools"
`;
}

/** The candidate: unpack the pushed verify copy and read what it is. */
function appScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("unsafe digest");
	const A = CANDIDATE_APP;
	return `${STOP}cd "${RUN_DIR}" || stop no-run-folder
[ "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}" ] || stop app-digest
tar -xzf app.tgz -C "${WF_DIR}/apps" || stop app-unpack
codesign --verify --deep --strict "${A}" || stop app-codesign
[ -x "${A}/Contents/Resources/bin/yen" ] || stop no-cli
echo "verify_id=$(defaults read "${A}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${A}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${A}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${A}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "marker=wf-app"
`;
}

/** The control: fetch the pinned 1.313 DMG, check its digest and install it. */
function installScript(url: string, sha: string): string {
	if (!/^https:\/\/[A-Za-z0-9._/-]+\.dmg$/.test(url))
		throw new Error("unsafe artifact URL");
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	const A = RELEASE_APP;
	return `${STOP}curl -fsSL --proto =https -o "${RUN_DIR}/app.dmg" "${url}" || stop download
[ "$(shasum -a 256 "${RUN_DIR}/app.dmg" | cut -d' ' -f1)" = "${sha}" ] || stop dmg-digest
echo "dmg_sha256=verified"
[ -e "${A}" ] && stop app-present
hdiutil attach -nobrowse -readonly -mountpoint "${WF_DIR}/mnt" "${RUN_DIR}/app.dmg" > /dev/null || stop dmg-attach
ditto "${WF_DIR}/mnt/YEN.app" "${A}" || stop app-copy
hdiutil detach "${WF_DIR}/mnt" > /dev/null || stop dmg-detach
codesign --verify --deep --strict "${A}" || stop app-codesign
echo "codesign=verified"
echo "gatekeeper=$(spctl -a -t exec "${A}" > /dev/null 2>&1 && echo accepted || echo rejected)"
[ -x "${A}/Contents/Resources/bin/yen" ] || stop no-cli
echo "bundle_id=$(defaults read "${A}/Contents/Info" CFBundleIdentifier)"
echo "version=$(defaults read "${A}/Contents/Info" CFBundleShortVersionString)"
echo "exe_sha256=$(shasum -a 256 "${A}/Contents/MacOS/yen" | cut -d' ' -f1)"
echo "marker=wf-install"
`;
}

/** The unified-log lines of a Command Line Tools install request, as the app probes read them (`appWatchScript`). */
const LOG_PREDICATE =
	'process == "xcode-select" OR process == "xcrun" OR process == "python3" OR process == "Install Command Line Developer Tools" OR eventMessage CONTAINS[c] "CommandLineTools" OR eventMessage CONTAINS[c] "xcode-select" OR eventMessage CONTAINS[c] "installondemand"';

/** Count the YEN processes: the release `yen`, a verify copy's `yenverify`, or an older `YEN`. */
const APPS = `ps -axo comm= | grep -cE '/(yen|yenverify|YEN)$' || true`;

/** Launch, let the pane run the job, poll the process table throughout, then read the commands, the poll and the log. */
function watchScript(plan: WebFixRun, timing: WebFixTiming): string {
	const O = `${WF_DIR}/out`;
	return `${STOP}O="${O}"
echo "installer_before=$(ps -axww -o comm= | grep -c '${INSTALLER}' || true)"
[ "$(ps -axww -o comm= | grep -c '${INSTALLER}' || true)" = 0 ] || stop installer-before
echo "apps_before=$(${APPS})"
[ "$(${APPS})" = 0 ] || stop app-before
[ -f "${WF_DIR}/job/web.sh" ] || stop no-job
${heredoc(`${WF_DIR}/triggers.pl`, TRIGGERS_PL, "YEN_PL")}${heredoc(`${WF_DIR}/xcselect.pl`, XCSELECT_PL, "YEN_PL")}log_start=$(date '+%Y-%m-%d %H:%M:%S')
t0=$(perl -MTime::HiRes=time -e 'printf "%.2f", time')
( end=$(( $(date +%s) + 400 )); while [ ! -e "$O/poll-stop" ] && [ "$(date +%s)" -lt "$end" ]; do echo "@ $(perl -MTime::HiRes=time -e 'printf "%.2f", time')"; ps -axww -o pid=,ppid=,comm=; sleep 0.1; done > "$O/poll.txt" 2>&1 ) < /dev/null &
poller=$!
open -a "${plan.app}" 2> "$O/open-stderr.txt" || stop open-failed
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x ${plan.exe} | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
[ -n "$pid" ] || stop no-app-pid
echo "$pid" > "$O/app-pid"
echo "app_pid_recorded=yes"
echo "app_executable=$(ps -o comm= -p "$pid")"
i=0
while [ ! -e "$O/web-done" ] && [ $i -lt 1500 ]; do sleep 0.1; i=$((i+1)); done
if [ -e "$O/web-done" ]; then echo "web_done=yes"; else echo "web_done=no"; fi
echo "apps_during=$(${APPS})"
sleep ${timing.after}
: > "$O/poll-stop"
wait "$poller" 2> /dev/null || true
echo "installer_after=$(ps -axww -o comm= | grep -c '${INSTALLER}' || true)"
echo "answers_after=$(ls /private/tmp | grep -c '^yen-web-command\\.' || true)"
if kill -0 "$pid" 2> /dev/null; then echo "app_alive=yes"; else echo "app_alive=no"; fi
if [ -f "$O/pane.txt" ]; then cat "$O/pane.txt"; else echo "pane_ran=no"; fi
${COMMAND_MARKERS}echo "poll_first=$(sed -n 's/^@ //p' "$O/poll.txt" | head -1 | perl -ne "printf '%.1f', \\$_ - $t0")"
echo "poll_last=$(sed -n 's/^@ //p' "$O/poll.txt" | tail -1 | perl -ne "printf '%.1f', \\$_ - $t0")"
SHIMS="${SHIM_NAMES.join(",")}" DEPTH=10 perl "${WF_DIR}/triggers.pl" "$O/poll.txt" "$t0" "$pid" | grep -v '^END$'
log show --style syslog --info --debug --start "$log_start" --predicate '${LOG_PREDICATE}' > "$O/install-log.txt" 2> /dev/null
echo "log_exit=$?"
perl "${WF_DIR}/xcselect.pl" "$O/install-log.txt" "$t0" "$pid" | grep -v '^END$'
echo "marker=wf-watch"
`;
}

const END = `${STOP}pid=$(cat "${WF_DIR}/out/app-pid" 2> /dev/null)
[ -n "$pid" ] || stop no-app-pid
kill -TERM "$pid" 2> /dev/null || true
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended=no"; else echo "ended=yes"; fi
echo "installer_end=$(ps -axww -o comm= | grep -c '${INSTALLER}' || true)"
echo "marker=wf-end"
`;

export interface WebFixStep {
	name: string;
	script: string;
	seconds: number;
}

/** The pinned 1.313 DMG the control installs. */
export interface ReleaseDmg {
	url: string;
	sha256: string;
}

/**
 * The run's steps after identify (and, for the candidate, the push of the
 * copy): `appSha` is the digest of the pushed `app.tgz`; the control installs
 * `release` instead.
 */
export function webFixSteps(
	run: string,
	appSha: string,
	release: ReleaseDmg,
	timing: WebFixTiming = WF_TIMING,
): WebFixStep[] {
	const plan = WF_RUNS[run];
	if (!plan) throw new Error(`no run ${run}`);
	return [
		{ name: "wf-tools", script: toolsScript(plan), seconds: 120 },
		plan.control
			? {
					name: "wf-install",
					script: installScript(release.url, release.sha256),
					seconds: 600,
				}
			: { name: "wf-app", script: appScript(appSha), seconds: 300 },
		{ name: "wf-watch", script: watchScript(plan, timing), seconds: 360 },
		{ name: "wf-end", script: END, seconds: 120 },
	];
}

// ---- the record and its judgment ----

export interface WebFixRecord {
	id: string;
	control: boolean;
	app: { commit: string; version: string; exe_sha256: string };
	steps: Record<string, Record<string, string>>;
	guest?: { cleanup?: { deleted?: boolean } };
}

export interface WebFixFact {
	fact: (typeof WF_FACTS)[number];
	holds: boolean;
	observed: string;
}

/** A value the step printed, or "?" when it printed none. */
const at = (kv: Record<string, string>, key: string) => kv[key] ?? "?";

/** A printed number of seconds; NaN for an empty or missing value. */
const num = (v: string | undefined) =>
	/^-?[0-9]+(\.[0-9]+)?$/.test(v ?? "") ? Number(v) : Number.NaN;

/** The `trigger_<n>` lines of the poll: seconds from t0, name, ancestors, and whether the app is one of them. */
export function triggersOf(
	w: Record<string, string>,
): { seconds: number; name: string; chain: string; underApp: boolean }[] {
	return Object.entries(w)
		.filter(([k]) => /^trigger_\d+$/.test(k))
		.sort(([a], [b]) => Number(a.slice(8)) - Number(b.slice(8)))
		.map(([, v]) => {
			const [s, name, chain, under] = v.split("|");
			return {
				seconds: num(s),
				name: name ?? "",
				chain: chain ?? "",
				underApp: under === "yes",
			};
		});
}

const cmd = (w: Record<string, string>, name: string, field: string) =>
	w[`cmd_${name}_${field}`];

const said = (w: Record<string, string>, name: string) =>
	`${name} exit ${cmd(w, name, "exit") ?? "?"} out "${cmd(w, name, "out1") ?? "?"}"${cmd(w, name, "out2") ? ` "${cmd(w, name, "out2")}"` : ""} err "${cmd(w, name, "err1") ?? "?"}"`;

/** The acknowledged line the run's CLI must print after a status: its target, or none when it names no target. */
const ackLine = (plan: WebFixRun) =>
	plan.target ? `acknowledged_executable=${plan.target}` : "";

const statusSays = (
	w: Record<string, string>,
	name: string,
	state: string,
	plan: WebFixRun,
) =>
	cmd(w, name, "exit") === "0" &&
	cmd(w, name, "out1") === state &&
	cmd(w, name, "out2") === ackLine(plan) &&
	cmd(w, name, "out_lines") === (plan.target ? "2" : "1") &&
	cmd(w, name, "err_lines") === "0";

export function judgeWebFix(r: WebFixRecord): WebFixFact[] {
	const plan = WF_RUNS[r.id];
	if (!plan) return [];
	const w = r.steps["wf-watch"] ?? {};
	const e = r.steps["wf-end"] ?? {};
	const lefts = WF_COMMANDS.map((c) => cmd(w, c.name, "left") ?? "?");
	const triggers = triggersOf(w);
	const samples = Number(w.poll_samples ?? "0");
	const firstStart = num(cmd(w, WF_COMMANDS[0]?.name ?? "", "start"));
	const lastEnd = num(cmd(w, WF_COMMANDS.at(-1)?.name ?? "", "end"));
	const covered =
		num(w.poll_first) <= firstStart && num(w.poll_last) >= lastEnd;
	return [
		{
			fact: "status-answers",
			holds: statusSays(w, "status-before", WF_ANSWERS.closed, plan),
			observed: said(w, "status-before"),
		},
		{
			fact: "open-answers",
			holds:
				cmd(w, "open", "exit") === "0" &&
				cmd(w, "open", "out1") === WF_ANSWERS.opened &&
				cmd(w, "open", "out_lines") === "1" &&
				statusSays(w, "status-after", WF_ANSWERS.open, plan),
			observed: `${said(w, "open")}; ${said(w, "status-after")}`,
		},
		{
			fact: "rejected-answers",
			holds:
				cmd(w, "rejected", "exit") === "2" &&
				cmd(w, "rejected", "err1") === WF_ANSWERS.rejected &&
				cmd(w, "rejected", "err_lines") === "1" &&
				cmd(w, "rejected", "out_lines") === "0",
			observed: said(w, "rejected"),
		},
		{
			fact: "no-answer-file-left",
			holds:
				lefts.every((v) => v === "0") &&
				w.answers_after === "0" &&
				w.commands === String(WF_COMMANDS.length),
			observed: `answer files in /tmp after ${WF_COMMANDS.map((c, i) => `${c.name} ${lefts[i]}`).join(", ")}; at the end ${at(w, "answers_after")}`,
		},
		{
			fact: "no-install-window",
			holds:
				triggers.length === 0 &&
				w.triggers === "0" &&
				samples >= WF_MIN_SAMPLES &&
				covered &&
				w.log_exit === "0" &&
				w.xcselect_requests === "0" &&
				w.installer_after === "0" &&
				e.installer_end === "0",
			observed: `poll ${samples} samples from ${at(w, "poll_first")} s to ${at(w, "poll_last")} s, commands ${Number.isNaN(firstStart) ? "?" : firstStart} s to ${Number.isNaN(lastEnd) ? "?" : lastEnd} s; sighted ${triggers.length === 0 ? "none" : triggers.map((t) => `${t.name} at ${t.seconds} s under ${t.chain}${t.underApp ? " (app)" : ""}`).join(", ")}; install requests ${at(w, "xcselect_requests")} (log exit ${at(w, "log_exit")}); ${INSTALLER} after the job ${at(w, "installer_after")}, at the end ${at(e, "installer_end")}`,
		},
	];
}

/** A check: true when it holds, with the finding it gives when it does not. */
type Check = [boolean, string];

/** The clone before the run: no YEN, no developer tools, python3 the shim, plutil and osascript real, and nothing left over. */
function toolsChecks(t: Record<string, string>): Check[] {
	return [
		[t.yen_before === "absent", "the clone already held YEN"],
		[
			t.developer_tools === "absent" && t.real_python === "absent",
			"the guest has the developer tools",
		],
		[
			t.python3_shim === "yes" && Number(t.shims_named ?? "0") >= 2,
			"/usr/bin/python3 is not the developer-tools shim",
		],
		[
			t.plutil_shim === "no" && t.osascript_shim === "no",
			"plutil or osascript is the shim",
		],
		[
			t.answers_before === "0" && t.installer_before === "0",
			"an answer file or the install window was there before the run",
		],
	];
}

/** The app under test: the verified 1.313 release, or the copy of the signed candidate. */
function appChecks(r: WebFixRecord, plan: WebFixRun, commit: string): Check[] {
	if (plan.control) {
		const i = r.steps["wf-install"] ?? {};
		return [
			[
				i.version === "1.313" &&
					i.bundle_id === "com.yenchat.yen" &&
					i.dmg_sha256 === "verified" &&
					i.codesign === "verified",
				"the control is not the verified 1.313 release",
			],
		];
	}
	return [
		[
			r.steps["wf-app"]?.verify_id === "com.yenchat.yenverify",
			"the copy carries the wrong identifier",
		],
		[
			commit.length >= 7 && r.app.commit.startsWith(commit),
			`the copy carries commit ${r.app.commit}, not ${commit}`,
		],
	];
}

/** The watch and the end: the pane ran the whole job alone with the system python3, nothing started before it, the app ended and the clone went. */
function runChecks(r: WebFixRecord): Check[] {
	const w = r.steps["wf-watch"] ?? {};
	const firstStart = num(cmd(w, WF_COMMANDS[0]?.name ?? "", "start"));
	return [
		[
			w.pane_ran === "yes" && w.pane_python3 === "/usr/bin/python3",
			"the pane did not run the job with the system python3 first on its PATH",
		],
		[w.apps_during === "1", "another YEN ran beside the app"],
		[w.web_done === "yes", "the job did not finish"],
		...WF_COMMANDS.map((c): Check => {
			const exit = cmd(w, c.name, "exit");
			return [
				exit !== undefined && exit !== "142",
				`${c.name} has no exit or ran past its limit`,
			];
		}),
		[
			triggersOf(w).every((x) => x.seconds >= firstStart),
			"a shim or the install window started before the first command",
		],
		[r.steps["wf-end"]?.ended === "yes", "the app did not end by SIGTERM"],
		[r.guest?.cleanup?.deleted === true, "the clone was not deleted"],
	];
}

/** The control's own reason: its CLI started python3 from the pane after the first command, and the install window came. */
function controlReasonCheck(r: WebFixRecord): Check {
	const w = r.steps["wf-watch"] ?? {};
	const firstStart = num(cmd(w, WF_COMMANDS[0]?.name ?? "", "start"));
	const triggers = triggersOf(w);
	return [
		triggers.some(
			(x) => x.name === "python3" && x.underApp && x.seconds >= firstStart,
		) && triggers.some((x) => x.name === INSTALLER),
		"the control's CLI did not start python3 and the install window after its first command",
	];
}

/**
 * Why a record does not stand: a wrong run or copy, a guest that is not
 * without the developer tools, a stub that is not the shim, a run that did not
 * finish, a clone that was not deleted; a candidate fact that fails; a control
 * fact that holds; and a control whose install window did not come from its
 * CLI's python3 after the first command.
 */
export function webFixFindings(r: WebFixRecord, commit: string): string[] {
	const plan = WF_RUNS[r.id];
	if (!plan) return [`${r.id}: no such run`];
	const checks: Check[] = [
		[r.control === plan.control, "the control mark is wrong"],
		...toolsChecks(r.steps["wf-tools"] ?? {}),
		...appChecks(r, plan, commit),
		...runChecks(r),
	];
	const facts = judgeWebFix(r)
		.filter((f) => f.holds === plan.control)
		.map((f) =>
			plan.control
				? `${r.id}: control fact ${f.fact} holds: ${f.observed}`
				: `${r.id}: fact ${f.fact} fails: ${f.observed}`,
		);
	if (plan.control) checks.push(controlReasonCheck(r));
	return [
		...checks.filter(([ok]) => !ok).map(([, what]) => `${r.id}: ${what}`),
		...facts,
	];
}
