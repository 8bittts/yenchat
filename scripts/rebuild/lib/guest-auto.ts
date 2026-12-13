// The steps of the automation runs (`_docs/16-rebuild.md` → Shells,
// AppleScript and cycles in the guest) as data: one clone and one app per run,
// and a fixed list of guest scripts that each print `key=value` markers and
// end with their own name. 1.313 and the candidate get the same list.
//
// No step sends a key, mouse or clipboard event, answers a dialog or changes a
// privacy setting. A step signals only processes the run recorded.

import { canonicalLine, sha256 } from "../../lib/rebuild-data";
import {
	ASKED_PL,
	ATTACH_EXP,
	appleScripts,
	attachJob,
	bashProfile,
	cutSh,
	eventsJob,
	INPUT_CHUNKS,
	INPUT_LINES,
	ideJob,
	inputJob,
	inputText,
	loadJob,
	type Places,
	READER_PL,
	RESIZE_PL,
	readerJob,
	resizeJob,
	SERVING_PL,
	SIZES,
	servingSh,
	shellFacts,
	stateJob,
	undoJob,
	zshRc,
} from "./guest-auto-jobs";
import { PV_DIR, sshServerScript, sshStopScript } from "./guest-privacy";
import { LOAD_PL } from "./guest-privacy-tools";
import { APP_PATH, RUN_DIR, sessionsScript } from "./guest-run";
import {
	appleEventsScript,
	faultScript,
	launchSessionsScript,
	openPaneScript,
	SE_DIR,
	sampleSessionsScript,
	sessionToolsScript,
	watchScript,
	ZMX_STATE,
} from "./guest-sessions";
import {
	APP_EXECUTABLE,
	type AppKind,
	type EndMethod,
	STAGE_DIR,
	SV_DIR,
} from "./guest-survival";

export const AU_DIR = `${RUN_DIR}/au`;
export const PLACES: Places = {
	app: APP_PATH,
	peer: `${AU_DIR}/peer/YEN.app`,
	se: SE_DIR,
	au: AU_DIR,
	ssh: `${PV_DIR}/ssh`,
};

export type Family = "shell" | "script";
/** A settled count that keeps a pane is judged over three runs of each app, so each shell run has three records. */
export const AUTO_RUNS: Record<
	string,
	{ family: Family; app: AppKind; repeats: number }
> = {
	"au-shell-release": { family: "shell", app: "release", repeats: 3 },
	"au-shell-candidate": { family: "shell", app: "candidate", repeats: 3 },
	"au-script-release": { family: "script", app: "release", repeats: 1 },
	"au-script-candidate": { family: "script", app: "candidate", repeats: 1 },
};

/** The record name of one repeat of a run: `<run>`, or `<run>-<n>` for a run with repeats. */
export function recordName(run: string, repeat: number): string {
	const most = AUTO_RUNS[run]?.repeats ?? 0;
	if (!Number.isInteger(repeat) || repeat < 1 || repeat > most)
		throw new Error(`--repeat of ${run} must be 1 to ${most}`);
	return most === 1 ? run : `${run}-${repeat}`;
}

/** Every record that the committed tree must hold, with its run and repeat. */
export const RECORDS: Record<string, { run: string; repeat: number }> =
	Object.fromEntries(
		Object.entries(AUTO_RUNS).flatMap(([run, { repeats }]) =>
			Array.from({ length: repeats }, (_, i) => [
				recordName(run, i + 1),
				{ run, repeat: i + 1 },
			]),
		),
	);

const DOMAIN = "com.yenchat.yen";
const P = PLACES;
const Z = `$HOME/${ZMX_STATE}`;
const YEN = `${APP_PATH}/Contents/Resources/bin/yen`;
const NOW = `perl -MTime::HiRes=time -e 'printf "%.2f", time'`;

const LABEL = /^[a-z][a-z0-9-]{0,20}$/;
function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

// ---- the files ----

export const BASH_LAUNCH = [
	"bash-plain",
	"bash-source",
	"bash-init",
	"zsh-init",
] as const;
export const SHELLS = [...BASH_LAUNCH, "zsh-auto"] as const;
/** The panes whose shells every restart must keep. */
export const KEPT = ["zsh-auto", "resize", "served", "attach"] as const;
/** The sizes asked for while `vt-window-resize-allowed` has its default. */
export const SIZES_OFF = SIZES.slice(0, 2);

const FOLDERS: Record<Family, readonly string[]> = {
	shell: [...SHELLS, "load", "resize", "served", "doomed", "attach", "cycle"],
	script: [
		"events",
		"win",
		"tab",
		"load",
		"input",
		"read-all",
		"read-cut",
		"undo",
		"u-pane",
		"u-tab",
		"u-window",
		"u-late",
		"u-quit",
		"probe",
		"probe-never",
		"events-off",
	],
};

const JOBS: Record<Family, Record<string, string>> = {
	shell: {
		"bash-plain": resizeJob(P, "resize-off", SIZES_OFF),
		"bash-source": ideJob(P),
		load: loadJob(P),
		resize: resizeJob(P, "resize"),
		attach: attachJob(P),
	},
	script: {
		events: eventsJob(P, "events"),
		"events-off": eventsJob(P, "events-off"),
		load: loadJob(P),
		input: inputJob(P),
		"read-all": readerJob(P, "read-all"),
		"read-cut": readerJob(P, "read-cut"),
		undo: undoJob(P),
		probe: stateJob(P, "probe"),
		"probe-never": stateJob(P, "probe-never"),
	},
};

const inputChunks = (): Record<string, string> => {
	const lines = inputText().split("\n").slice(0, -1);
	const size = INPUT_LINES / INPUT_CHUNKS;
	return Object.fromEntries([
		...Array.from({ length: INPUT_CHUNKS }, (_, i) => [
			`${AU_DIR}/input/${i}.txt`,
			lines.slice(i * size, (i + 1) * size).join("\n"),
		]),
		[`${AU_DIR}/input/end.txt`, "END"],
	]);
};

const stub = (name: string) =>
	`#!/bin/sh\necho ${name} >> "${AU_DIR}/out/shims.txt"\necho "xcode-select: note: No developer tools were found" >&2\nexit 1`;

/** Every file a run puts into its clone, by absolute path. */
export function filesOf(family: Family): Record<string, string> {
	const bin = `${AU_DIR}/bin`;
	const common = {
		[`${bin}/shell-facts.sh`]: shellFacts(P),
		[`${bin}/load.pl`]: LOAD_PL,
		[`${bin}/asked.pl`]: ASKED_PL,
		"$HOME/.zshrc": zshRc(P),
		...Object.fromEntries(
			Object.entries(JOBS[family]).map(([l, t]) => [
				`${AU_DIR}/job/${l}.sh`,
				t,
			]),
		),
	};
	if (family === "script")
		return {
			...common,
			[`${bin}/reader.pl`]: READER_PL,
			...inputChunks(),
			...Object.fromEntries(
				Object.entries(appleScripts(P)).map(([n, t]) => [
					`${AU_DIR}/as/${n}.applescript`,
					t,
				]),
			),
		};
	return {
		...common,
		"$HOME/.bash_profile": bashProfile(P),
		[`${bin}/resize.pl`]: RESIZE_PL,
		[`${bin}/attach.exp`]: ATTACH_EXP,
		[`${bin}/cut.sh`]: cutSh(P),
		[`${bin}/serving.pl`]: SERVING_PL,
		[`${bin}/serving.sh`]: servingSh(P),
		[`${AU_DIR}/proj/package.json`]: '{"name":"fixture"}',
		[`${AU_DIR}/proj/.env`]: "YEN_AU_VALUE=1",
		...Object.fromEntries(
			["python3", "git", "swift"].map((n) => [`${AU_DIR}/stub/${n}`, stub(n)]),
		),
	};
}

/** Write the files, check each program's syntax and copy the app under test to the peer's path. */
export function autoToolsScript(family: Family): string {
	const files = filesOf(family);
	const writes = Object.entries(files).map(([path, text]) => {
		need(!/^YEN_AU_FILE$/m.test(text), "file text");
		return `cat > "${path}" <<'YEN_AU_FILE'\n${text.replace(/\n$/, "")}\nYEN_AU_FILE`;
	});
	const peer =
		family === "shell"
			? `mkdir -p "${AU_DIR}/peer" "${PV_DIR}"
ditto "${APP_PATH}" "${P.peer}"
echo "peer_zmx_sha256=$(shasum -a 256 "${P.peer}/Contents/Resources/bin/zmx" | cut -d' ' -f1)"
echo "peer_exe_sha256=$(shasum -a 256 "${P.peer}/Contents/MacOS/yen" | cut -d' ' -f1)"
chmod 755 "${AU_DIR}"/stub/*
/bin/bash -n "$HOME/.bash_profile"`
			: `echo "input_files=$(ls "${AU_DIR}/input" | wc -l | tr -d ' ')"`;
	return `set -e
test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.bash_profile"
mkdir -p "${AU_DIR}"/bin "${AU_DIR}"/job "${AU_DIR}"/out "${AU_DIR}"/proj "${AU_DIR}"/stub "${AU_DIR}"/as "${AU_DIR}"/input
for l in ${FOLDERS[family].join(" ")}; do mkdir -p "${SE_DIR}/work/$l/sub"; done
${writes.join("\n")}
for f in "${AU_DIR}"/job/*.sh "${AU_DIR}"/bin/*.sh; do /bin/sh -n "$f"; done
for f in "${AU_DIR}"/bin/*.pl; do perl -c "$f" 2> /dev/null; done
/bin/zsh -n "$HOME/.zshrc"
${peer}
echo "files=${writes.length}"
echo "marker=au-tools"
`;
}

// ---- the steps ----

/** Write the whole config and the preferences every launch has: no update question, and a short reaper interval. */
export function configScript(n: number, lines: string[]): string {
	for (const l of lines)
		need(/^[a-z-]+ = [A-Za-z0-9:/._-]+$/.test(l), "config line");
	return `set -e
if pgrep -x yen > /dev/null; then echo "an app still runs"; exit 1; fi
C="$HOME/Library/Application Support/${DOMAIN}"
mkdir -p "$C"
printf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")} > "$C/config.yen"
defaults write ${DOMAIN} SUEnableAutomaticChecks -bool false
defaults write ${DOMAIN} com.yenchat.yen.persistentSessionReaperIntervalSeconds -float 10
echo "config_lines=$(grep -c . "$C/config.yen" | tr -d ' ')"
echo "marker=au-config-${n}"
`;
}

/** Open one pane per folder through LaunchServices. */
export function openScript(tag: string, labels: readonly string[]): string {
	for (const l of [tag, ...labels]) need(LABEL.test(l), "label");
	return `set -e
for l in ${labels.join(" ")}; do open -a "${APP_PATH}" "${SE_DIR}/work/$l"; sleep 1; done
echo "marker=au-open-${tag}"
`;
}

/**
 * Run a step as a program of its own. When it ends early, its error names the
 * command and the last lines it printed, which a script on standard input
 * would lose. A program that stays behind holds the step's files and not the
 * connection.
 */
export function reported(script: string, dir = RUN_DIR): string {
	need(!script.includes("YEN_AU_STEP"), "step text");
	return `mkdir -p "${dir}"
cat > "${dir}/step.sh" <<'YEN_AU_STEP'
trap 'rc=$?; [ "$rc" -eq 0 ] || echo "exit $rc in: $BASH_COMMAND" >&2' EXIT
${script}YEN_AU_STEP
rc=0; /bin/sh "${dir}/step.sh" > "${dir}/step.out" 2> "${dir}/step.err" < /dev/null || rc=$?
if [ "$rc" -ne 0 ]; then { tail -20 "${dir}/step.out"; tail -20 "${dir}/step.err"; } >&2; exit "$rc"; fi
cat "${dir}/step.out"
`;
}

/** Wait for a job's result file and print its lines. A job that gave none leaves what it had written and its last error. */
export function resultScript(name: string, seconds: number): string {
	need(LABEL.test(name), "result name");
	const f = `${AU_DIR}/out/${name}`;
	return `set -e
i=0; while [ ! -e "${f}.txt" ] && [ $i -lt ${seconds} ]; do sleep 1; i=$((i+1)); done
if [ -e "${f}.txt" ]; then echo "result=yes"; sed -n '/=/p' "${f}.txt"; else
  echo "result=no"
  if [ -e "${f}.new" ]; then sed -n '/=/s/^/partial_/p' "${f}.new"; fi
  last=none; if [ -s "${f}.err" ]; then last=$(tail -1 "${f}.err"); fi
  printf 'last_error=%s\\n' "$last"
fi
echo "marker=au-result-${name}"
`;
}

/**
 * Print each shell's own facts, interrupt its empty prompt so that it draws
 * the next one in `sub`, and read from the app's CLI which folder the session
 * reported. A folder other than `sub` was never reported by the shell.
 */
export function shellsScript(tag: string, labels: readonly string[]): string {
	for (const l of [tag, ...labels]) need(LABEL.test(l), "label");
	return `set -e
O="${AU_DIR}/out"
for l in ${labels.join(" ")}; do
  i=0; while [ ! -e "$O/shell-$l.txt" ] && [ $i -lt 90 ]; do sleep 1; i=$((i+1)); done
  if [ -e "${AU_DIR}/job/$l.sh" ]; then i=0; while [ ! -e "$O/$l.done" ] && [ $i -lt 200 ]; do sleep 1; i=$((i+1)); done; fi
  [ -e "$O/shell-$l.txt" ] || { echo "$l.recorded=no"; continue; }
  echo "$l.recorded=yes"
  sed "s/^/$l./" "$O/shell-$l.txt"
  pid=$(sed -n 's/^pid=//p' "$O/shell-$l.txt")
  case "$(basename -- "$(ps -o comm= -p "$pid" 2> /dev/null)")" in bash|-bash|zsh|-zsh) kill -INT "$pid" ;; esac
done
sleep 3
rc=0; "${YEN}" sessions list --porcelain > "$O/list.txt" 2> /dev/null || rc=$?
echo "list_exit=$rc"
for l in ${labels.join(" ")}; do
  id=$(sed -n 's/^session=//p' "$O/shell-$l.txt" 2> /dev/null || true)
  dir=$(awk -F'\\t' -v id="\${id:-none}" '$1 == id { print $4 }' "$O/list.txt")
  case "$dir" in "${SE_DIR}/work/$l/sub") c=reported ;; "") c=unlisted ;; *) c=not-reported ;; esac
  echo "$l.folder=$c"
done
echo "marker=au-shells-${tag}"
`;
}

/** Hang up the recorded shells, so the next launch starts with none of them. */
export function endShellsScript(labels: readonly string[]): string {
	return `set -e
for l in ${labels.join(" ")}; do
  pid=$(sed -n 's/^pid=//p' "${AU_DIR}/out/shell-$l.txt")
  case "$(basename -- "$(ps -o comm= -p "$pid" 2> /dev/null)")" in bash|-bash|zsh|-zsh) kill -HUP "$pid" ;; esac
done
i=0; while [ "$(find "${Z}" -maxdepth 1 -type s | wc -l | tr -d ' ')" != 0 ] && [ $i -lt 30 ]; do sleep 1; i=$((i+1)); done
echo "sockets=$(find "${Z}" -maxdepth 1 -type s | wc -l | tr -d ' ')"
echo "marker=au-end-shells"
`;
}

/** End the recorded app: a handled quit through AppKit, or SIGKILL. */
export function endScript(n: number, method: EndMethod): string {
	const quit = `osascript -l JavaScript "${SV_DIR}/quit.js" "$app" > /dev/null 2>&1 || true
  i=0; while kill -0 "$app" 2> /dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
  if kill -0 "$app" 2> /dev/null; then kill -KILL "$app"; echo "ended_by=quit-timeout"; else echo "ended_by=quit"; fi`;
	return `set -e
app=$(cat "${SV_DIR}/app-pid.txt")
if [ "$(ps -o comm= -p "$app" 2> /dev/null || true)" != "${APP_EXECUTABLE}" ]; then echo "ended_by=died"; else
  ${method === "quit" ? quit : `kill -KILL "$app"; echo "ended_by=kill"`}
fi
sleep 3
echo "marker=au-end-${n}"
`;
}

/** The cases of the remote command that must fail, each with the exit status of 01-architecture → Remote attach. */
export const REMOTE_EXITS = [
	{ id: "listed", host: "yen-loop", app: P.peer, args: "list", exit: 0 },
	{ id: "unreachable", host: "yen-gone", app: P.peer, args: "list", exit: 10 },
	{
		id: "not-installed",
		host: "yen-loop",
		app: `${AU_DIR}/none/YEN.app`,
		args: "list",
		exit: 12,
	},
	{ id: "key-refused", host: "yen-deny", app: P.peer, args: "list", exit: 16 },
] as const;

/**
 * Name the session that is served and remove its client record, so the peer's
 * CLI attaches with the zmx of its own bundle (01-architecture: sockets
 * without a build record use the bundled client) and the process table shows
 * which copy of the app serves. Trust the server's key and add a host with no
 * server and one whose key the server does not know.
 */
export function remoteSetupScript(): string {
	return `set -e
S="${P.ssh}"; port=$(cat "$S/port")
id=$(awk '$1 == "served" { print $2 }' "${SE_DIR}/sessions.txt")
test -S "${Z}/$id"
echo "$id" > "${AU_DIR}/served.txt"
awk '$1 == "doomed" { print $2 }' "${SE_DIR}/sessions.txt" > "${AU_DIR}/doomed.txt"
/bin/rm "${Z}/$id.zmx"
echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "$S/host.pub")" > "$HOME/.ssh/known_hosts"
printf '%s\\n' "Host yen-gone" "  HostName 127.0.0.1" "  Port 1" "Host yen-deny" "  HostName 127.0.0.1" "  Port $port" "  IdentityFile $S/other" "  IdentitiesOnly yes" >> "$HOME/.ssh/config"
echo "marker=au-remote-setup"
`;
}

export function remoteExitsScript(): string {
	const runs = REMOTE_EXITS.map(
		(c) =>
			`rc=0; YEN_REMOTE_APP="${c.app}" perl -e 'alarm 40; exec @ARGV' "${YEN}" sessions ${c.args} --host ${c.host} < /dev/null > /dev/null 2>&1 || rc=$?
echo "exit_${c.id}=$rc"`,
	);
	return `set -e
${runs.join("\n")}
echo "marker=au-remote-exits"
`;
}

/** What the app and its sessions hold: terminals, zmx programs, `login` wrappers and sockets. */
const CENSUS = `census() {
  app=$(cat "${SV_DIR}/app-pid.txt")
  ps -axww -o pid=,ppid=,comm= > "${AU_DIR}/out/ps.txt"
  alive=no; [ "$(ps -o comm= -p "$app" 2> /dev/null || true)" != "${APP_EXECUTABLE}" ] || alive=yes
  echo "$1.app=$alive"
  echo "$1.terminals=$(lsof -nP -p "$app" 2> /dev/null | grep -c '/dev/ptmx' || true)"
  echo "$1.zmx=$(grep -Ec '/zmx(-[0-9a-f]{16})?$' "${AU_DIR}/out/ps.txt" || true)"
  echo "$1.login=$(awk -v a="$app" '$2 == a && $3 ~ /login$/' "${AU_DIR}/out/ps.txt" | wc -l | tr -d ' ')"
  echo "$1.sockets=$(find "${Z}" -maxdepth 1 -type s | wc -l | tr -d ' ')"
  echo "$1.rss_kib=$(ps -o rss= -p "$app" 2> /dev/null | tr -d ' ' || true)"
}`;

/** The panes opened and ended, with a settled count after each half. */
export const CYCLES = 20;
/**
 * A settled count looks LOOKS times, LOOK_SECONDS apart, and first after the
 * undo time (5 s), the session's grace (2 s) and a margin. The number of looks
 * is fixed, so a count cannot stop early at a number that suits it.
 */
export const LOOKS = 13;
const FIRST_LOOK_SECONDS = 12;
const LOOK_SECONDS = 5;

/**
 * Which terminals the app holds, by the minor number of each `/dev/ptmx`
 * descriptor, which is also the number in the name of its other end
 * (`15,14` is `/dev/ttys014`). One that no child of the app runs on is kept;
 * so is a second descriptor of the same terminal. `out/panes.txt` has the
 * terminal, the name, the session and the times of each pane the cycles opened,
 * after those that were open before the cycles (`panes_before`).
 */
export const TERMINALS = `begin=$(${NOW}); : >> "${AU_DIR}/out/panes-before.txt"; cp "${AU_DIR}/out/panes-before.txt" "${AU_DIR}/out/panes.txt"
since() { perl -MTime::HiRes=time -e "printf '%.1f', time - $begin"; }
masters() { perl -ne 'next unless m{^(\\S+)\\s+(\\d+)\\s.*?\\s(\\S+)\\s+CHR\\s+\\d+,(\\d+)\\s.*/dev/ptmx$}; my ($c, $p, $f, $m) = ($1, $2, $3, $4); $c =~ s/\\W//g; print "$m $c $p $f\\n"' | sort -n; }
row() { paste -s -d "$1" - | sed 's/^$/none/'; }
holds() {
  app=$(cat "${SV_DIR}/app-pid.txt")
  { lsof -nP -p "$app" 2> /dev/null || true; } | masters | cut -d' ' -f1 > "${AU_DIR}/out/held.txt"
  ps -axo ppid=,tty= | awk -v a="$app" '$1 == a && $2 ~ /^ttys/ { print substr($2, 5) + 0 }' > "${AU_DIR}/out/used.txt"
  awk 'FILENAME == ARGV[1] { used[$1] = 1; next } !($1 in used) || seen[$1]++ { print $1 }' "${AU_DIR}/out/used.txt" "${AU_DIR}/out/held.txt" | sort -nu > "${AU_DIR}/out/kept.txt"
}
list() { if [ -s "$1" ]; then row , < "$1"; else echo none; fi; }
look() { holds; echo "$1=$(since)|$(list "${AU_DIR}/out/held.txt")|$(list "${AU_DIR}/out/kept.txt")"; }
terminal_of() {
  app=$(cat "${SV_DIR}/app-pid.txt")
  ps -axww -o ppid=,tty=,args= | awk -v a="$app" -v id="$1" '$2 !~ /^ttys/ { next } $1 == a { child[$2] = 1 } index($0, id) { has[$2] = 1 } END { t = "none"; for (x in has) if (x in child) t = substr(x, 5) + 0; print t }'
}
panes_before() {
  : > "${AU_DIR}/out/panes-before.txt"
  for d in "${SE_DIR}"/p/*; do
    if [ -f "$d/set.txt" ] && kill -0 "\${d##*/}" 2> /dev/null; then
      name=$(sed -n 's|^pwd=.*/||p' "$d/info.txt" | head -1); id=$(cut -d' ' -f3 "$d/set.txt"); m=$(terminal_of "$id")
      echo "$m $name $id earlier earlier" >> "${AU_DIR}/out/panes-before.txt"; echo "pane_$name=$m|$id"
    fi
  done
}
kept() {
  { lsof -nP 2> /dev/null || true; } | masters > "${AU_DIR}/out/masters.txt"
  while read -r m; do
    pane=$(awk -v m="$m" '$1 == m { p = $2 ", session " $3 ", opened " $4 ", closed " $5 } END { print (p ? p : "unknown") }' "${AU_DIR}/out/panes.txt")
    by=$(awk -v m="$m" '$1 == m { printf "%s%s %s %s", s, $2, $3, $4; s = " + " } END { if (s == "") printf "none" }' "${AU_DIR}/out/masters.txt")
    on=$({ ps -t "$(printf 'ttys%03d' "$m")" -o pid=,comm= 2> /dev/null || true; } | awk '{ n = $2; sub(/.*\\//, "", n); gsub(/[^A-Za-z0-9_-]/, "", n); printf "%s%s %s", s, n, $1; s = " + " } END { if (s == "") printf "none" }')
    echo "$m: pane $pane, held by $by, used by $on"
  done < "${AU_DIR}/out/kept.txt" > "${AU_DIR}/out/kept-by.txt"
  echo "$1.kept=$(if [ -s "${AU_DIR}/out/kept-by.txt" ]; then paste -s -d ';' "${AU_DIR}/out/kept-by.txt" | sed 's/;/; /g'; else echo none; fi)"
}`;

/** The terminal and the session of each pane, while the one that a later step ends is still open. */
const panesScript = () => `set -e
${TERMINALS}
panes_before
echo "marker=au-panes"
`;

/** Count and settle, open a pane and let its shell exit, and repeat that. */
export const CYCLE = `${CENSUS}
${TERMINALS}
settle() {
  sleep ${FIRST_LOOK_SECONDS}; k=1
  while [ $k -le ${LOOKS} ]; do
    look "$1_$k"; [ $k -eq ${LOOKS} ] || sleep ${LOOK_SECONDS}; k=$((k+1))
  done
  kept "$1"; census "$1"
}
shell_of() {
  for d in "${SE_DIR}"/p/*; do
    if [ -f "$d/counter.txt" ] && grep -qx "pwd=${SE_DIR}/work/cycle" "$d/info.txt" && kill -0 "\${d##*/}" 2> /dev/null; then echo "\${d##*/}"; return; fi
  done
}
open_one() {
  opened=$(since); t0=$(${NOW}); open -a "${APP_PATH}" "${SE_DIR}/work/cycle"
  pid=""; i=0; while [ -z "$pid" ] && [ $i -lt 240 ]; do pid=$(shell_of); [ -n "$pid" ] || sleep 0.25; i=$((i+1)); done
  [ -n "$pid" ] || return 1
  took=$(perl -MTime::HiRes=time -e "printf '%.1f', time - $t0")
  daemon=$(ps -o ppid= -p "$pid" | tr -d ' '); id=$(cut -d' ' -f3 "${SE_DIR}/p/$pid/set.txt"); terminal=$(terminal_of "$id")
}
fate() { echo "$took|$(kill -0 "$daemon" 2> /dev/null && echo alive || echo gone)|$([ -S "${Z}/$id" ] && echo socket || echo absent)"; }
end_one() {
  echo "1 exit " > "${SE_DIR}/p/$pid/cmd.txt"; kill -USR2 "$pid"
  i=0; while { kill -0 "$daemon" 2> /dev/null || [ -S "${Z}/$id" ]; } && [ $i -lt 60 ]; do sleep 0.25; i=$((i+1)); done
  closed=$(since); echo "$terminal $1 $id $opened $closed" >> "${AU_DIR}/out/panes.txt"; echo "pane_$1=$terminal|$opened|$closed|$id"
}
cycles() {
  n=$1; while [ $n -le "$2" ]; do
    if open_one; then end_one "$n"; echo "cycle_$n=$(fate)"; look "held_$n"; else echo "cycle_$n=none|none|none"; fi
    n=$((n+1))
  done
}`;

/**
 * Open a pane and let its shell exit, CYCLES times, while another pane prints.
 * Count what the app holds before, after each half, and while one more pane is
 * open. The second half tells a pane that stays from one more with each cycle.
 */
export function cyclesScript(): string {
	const half = CYCLES / 2;
	return `set -e
${CYCLE}
settle before
cycles 1 ${half}
settle middle
cycles ${half + 1} ${CYCLES}
if open_one; then echo "cycle_open=$(fate)"; census open; end_one open; else echo "cycle_open=none|none|none"; fi
settle after
echo "marker=au-cycles"
`;
}

export function censusScript(tag: string): string {
	need(LABEL.test(tag), "tag");
	return `set -e
${CENSUS}
census now
echo "marker=au-census-${tag}"
`;
}

/** The count after the quit again, with one client that the run starts itself and ends by its recorded PID. */
export function plantedScript(): string {
	return `set -e
${CENSUS}
id=$(awk '$1 == "served" { print $2 }' "${SE_DIR}/sessions.txt")
/usr/bin/expect -c "set timeout 30; spawn -noecho {${YEN}} sessions attach $id; expect eof" > /dev/null 2>&1 &
planted=$!
sleep 3
census now
kill "$planted"; sleep 2
echo "marker=au-census-planted"
`;
}

/** Whether the printing pane still prints: the age of its last progress line. */
export function loadScript(tag: string, stop = false): string {
	need(LABEL.test(tag), "tag");
	return `set -e
${stop ? `: > "${AU_DIR}/stop"; sleep 6` : ":"}
echo "load_points=$(wc -l < "${AU_DIR}/out/load-points.txt" | tr -d ' ')"
tail -1 "${AU_DIR}/out/load-points.txt" | perl -MTime::HiRes=time -ne 'printf "load_age=%.1f\\n", time - (split)[0]'
echo "marker=au-load-${tag}"
`;
}

const pauseScript = (tag: string, seconds: number) =>
	`sleep ${seconds}\necho "marker=au-pause-${tag}"\n`;

/** What the run ends with: the installed bundle, whether the release's team signed it, the crash records, and the developer tools dialog with who asked for it. */
export function closingScript(): string {
	return `set -e
echo "installed_sha256=$(shasum -a 256 "${APP_EXECUTABLE}" | cut -d' ' -f1)"
team() { codesign -dv "$1" 2>&1 | sed -n 's/^TeamIdentifier=//p'; }
release=$(team "${STAGE_DIR}/release/YEN.app")
echo "team=$([ -n "$release" ] && [ "$(team "${APP_PATH}")" = "$release" ] && echo release || echo other)"
start=$(date -r "$(cat "${SV_DIR}/t0.txt")" "+%Y-%m-%d %H:%M:%S")
log show --style syslog --info --debug --start "$start" --predicate 'eventMessage CONTAINS "installation request from"' 2> /dev/null | perl "${AU_DIR}/bin/asked.pl" "$start"
echo "crash_ips=$(find "$HOME/Library/Logs/DiagnosticReports" /Library/Logs/DiagnosticReports -iname 'yen*.ips' 2> /dev/null | wc -l | tr -d ' ')"
echo "crash_yencrash=$(find "$HOME/.local/state/yen/crash" -name '*.yencrash' 2> /dev/null | wc -l | tr -d ' ')"
echo "installers=$(pgrep -f 'Install Command Line Developer Tools' | wc -l | tr -d ' ')"
echo "marker=au-closing"
`;
}

// ---- the two lists ----

export interface GuestStep {
	name: string;
	script: string;
	seconds: number;
	/** How this step must end the app, when it ends one. */
	ends?: string;
}

/** One step, which reports where it ended early. */
export const guestStepOf = (
	name: string,
	script: string,
	seconds = 300,
): GuestStep => ({
	name,
	script: reported(script),
	seconds,
});
const s = guestStepOf;
const launch = (n: number, folder: string | null) =>
	s(`se-launch-${n}`, launchSessionsScript(n, folder));
export const endStep = (n: number, method: EndMethod): GuestStep => ({
	...s(`au-end-${n}`, endScript(n, method)),
	ends: method,
});
const end = endStep;
const result = (name: string, seconds: number) =>
	s(`au-result-${name}`, resultScript(name, seconds), seconds + 120);

/** A folder opens a window of its own, and a launch opens none, so each session is one the run opened. */
const WINDOWS = [
	"macos-dock-drop-behavior = new-window",
	"initial-window = false",
];
/** How each restart ends the app before it; the last one follows the killed daemon. */
export const RESTARTS: EndMethod[] = [
	"quit",
	"kill",
	"quit",
	"kill",
	"quit",
	"kill",
	"quit",
];
/** The session whose daemon ends before the last restart. */
export const KILLED = "attach";
/** The longest a restarted app may take to hold a client of every session. */
const BACK_SECONDS = 60;

const opening = (family: Family): GuestStep[] => [
	s("sessions", sessionsScript(true)),
	s("se-tools", sessionToolsScript([...FOLDERS[family]], "none")),
	s("au-tools", autoToolsScript(family)),
];
export const closing = (): GuestStep[] => [
	s("se-apple-events", appleEventsScript()),
	s("au-closing", closingScript()),
];

/** One restart: end the app, relaunch it and look at every session; `fault` ends the killed session's daemon first. */
export const restartSteps = (
	method: EndMethod,
	i: number,
	fault = i === RESTARTS.length - 1,
): GuestStep[] => {
	return [
		end(i + 2, method),
		...(fault
			? [s(`se-fault-${KILLED}`, faultScript(KILLED, "stale-socket"))]
			: []),
		launch(i + 3, null),
		s(
			`se-watch-r${i + 1}`,
			watchScript(`r${i + 1}`, BACK_SECONDS, "all"),
			BACK_SECONDS + 120,
		),
		s(`se-sample-r${i + 1}`, sampleSessionsScript(`r${i + 1}`)),
	];
};

const shellSteps = (): GuestStep[] => [
	...opening("shell"),
	s("au-config-1", configScript(1, [...WINDOWS, "command = /bin/bash"])),
	launch(1, "bash-plain"),
	s("au-open-bash", openScript("bash", BASH_LAUNCH.slice(1))),
	s("au-shells-bash", shellsScript("bash", BASH_LAUNCH), 1200),
	result("ide", 10),
	result("resize-off", 10),
	s("au-end-shells", endShellsScript(BASH_LAUNCH)),
	end(1, "quit"),
	s(
		"au-config-2",
		configScript(2, [...WINDOWS, "vt-window-resize-allowed = true"]),
	),
	launch(2, "zsh-auto"),
	s("au-shells-zsh", shellsScript("zsh", ["zsh-auto"]), 400),
	s("au-open-load", openScript("load", ["load"])),
	s("au-open-resize", openScript("resize", ["resize"])),
	result("resize", 120),
	s("se-open-zsh-auto", openPaneScript("zsh-auto", false)),
	s("se-open-resize", openPaneScript("resize", false)),
	s("se-open-served", openPaneScript("served", true)),
	s("se-open-doomed", openPaneScript("doomed", true)),
	s("pv-ssh-server", sshServerScript()),
	s("au-remote-setup", remoteSetupScript()),
	s("au-panes", panesScript()),
	s("au-open-attach", openScript("attach", ["attach"])),
	result("attach-peer", 300),
	result("attach-direct", 120),
	result("attach-ended", 120),
	result("attach-gone", 120),
	s("se-open-attach", openPaneScript("attach", false)),
	s("au-remote-exits", remoteExitsScript()),
	s("pv-ssh-stop", sshStopScript()),
	s("au-cycles", cyclesScript(), 1500),
	...RESTARTS.flatMap((method, i) => restartSteps(method, i)),
	s("au-load-running", loadScript("running")),
	s("au-load-stopped", loadScript("stopped", true)),
	end(RESTARTS.length + 2, "quit"),
	s("au-census-left", censusScript("left")),
	s("au-census-planted", plantedScript()),
	...closing(),
];

const scriptSteps = (): GuestStep[] => [
	...opening("script"),
	s("au-config-1", configScript(1, WINDOWS)),
	launch(1, "events"),
	result("events", 180),
	s("au-open-load", openScript("load", ["load"])),
	s("au-open-input", openScript("input", ["input"])),
	result("input", 400),
	s("au-load-running", loadScript("running")),
	s("au-load-stopped", loadScript("stopped", true)),
	s("au-open-undo", openScript("undo", ["undo"])),
	// Its last act is the app's own quit command.
	{ ...result("undo", 300), ends: "script" },
	launch(2, null),
	s("au-pause-restored", pauseScript("restored", 20)),
	s("au-open-probe", openScript("probe", ["probe"])),
	result("probe", 120),
	end(2, "quit"),
	s("au-config-3", configScript(3, [...WINDOWS, "window-save-state = never"])),
	launch(3, null),
	s("au-pause-never", pauseScript("never", 20)),
	s("au-open-probe-never", openScript("probe-never", ["probe-never"])),
	result("probe-never", 120),
	end(3, "quit"),
	s(
		"au-config-4",
		configScript(4, [
			...WINDOWS,
			"window-save-state = never",
			"macos-applescript = false",
		]),
	),
	launch(4, "events-off"),
	result("events-off", 180),
	end(4, "quit"),
	...closing(),
];

export const STEPS: Record<Family, GuestStep[]> = {
	shell: shellSteps(),
	script: scriptSteps(),
};

/** The digest of a family's steps, so a record of another list is refused. */
export const stepsDigest = (family: Family): string =>
	sha256(canonicalLine({ family, steps: STEPS[family] }));
