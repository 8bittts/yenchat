// The sessions-on run of the session directory in a disposable guest clone
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest,
// EPV-session-dir-private and the app half of EPV-session-dir-modes): before
// the pushed verify copy starts, the run plants the row's fixture in
// `~/.local/state/yen/zmx`, the directory 0755 with logs/ 0775, a bin/ that is
// a symlink to a folder 0755, and one file in each. The copy then starts with
// persistent sessions on, so its first pane runs under zmx and repairs the
// directory. The pane's `.zshrc` (the pane run's feeder) writes the
// ZMX_DIR_MODE its shell inherited from zmx and its pid, then a late marker
// 20 s on. The observation reads the modes, the sockets and the pane's answers.
// The control plants the same fixture with sessions off, so nothing repairs it.
// No file of another user is planted: that clause waits for a person. No key,
// mouse or clipboard event is sent, no dialog is answered, and the copy ends
// by SIGTERM to its recorded pid.

import { ZSHRC } from "./guest-pane-contracts";
import { RUN_DIR } from "./guest-run";

export const SD_DIR = `${RUN_DIR}/sd`;
export const SD_APP = `${SD_DIR}/apps/YENVerify.app`;
export const SD_DOMAIN = "com.yenchat.yenverify";
export const SD_RECORDS = "rebuild/guest/session-dir";

/** The candidate runs with sessions on; the control, with sessions off, must leave the planted modes as they are. */
export const SD_RUNS: Record<string, { control: boolean }> = {
	"sd-candidate": { control: false },
	"sd-control": { control: true },
};

/** The modes the plant leaves: the directory, logs/, the folder bin/ links to, a file in the directory and one in logs/. */
export const PLANTED = {
	dir: "755",
	logs: "775",
	target: "755",
	file: "640",
	logfile: "600",
} as const;
type Item = keyof typeof PLANTED;
const ITEMS = Object.keys(PLANTED) as Item[];

const D = '"$HOME/.local/state/yen/zmx"';
const PATHS: Record<Item, string> = {
	dir: D,
	logs: '"$HOME/.local/state/yen/zmx/logs"',
	target: `"${SD_DIR}/realbin"`,
	file: '"$HOME/.local/state/yen/zmx/planted.txt"',
	logfile: '"$HOME/.local/state/yen/zmx/logs/planted.log"',
};

/** The pane's lines: the mode its shell inherited and its pid, then a late marker. */
export const PANE_LINES = [
	'print -r -- "${ZMX_DIR_MODE-unset}|$$" > "$PC/out/pane.txt"',
	'sleep 20; print -r -- late > "$PC/out/late.txt"',
];

const heredoc = (path: string, text: string, tag: string) => {
	if (text.split("\n").includes(tag)) throw new Error("unsafe file text");
	return `cat > "${path}" <<'${tag}'\n${text.replace(/\n$/, "")}\n${tag}\n`;
};

const modes = (prefix: string) =>
	`${ITEMS.map((i) => `echo "${prefix}_${i}=$(stat -f %Lp ${PATHS[i]} 2> /dev/null)"`).join("\n")}
if [ -L ${D}/bin ]; then echo "bin_link=yes"; else echo "bin_link=no"; fi
`;

const TOOLS = `set -e
test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.zshenv"
if ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
mkdir -p "${SD_DIR}/job" "${SD_DIR}/out" "${SD_DIR}/apps" "${SD_DIR}/work/use"
printf 'export PC="%s"\\n' "${SD_DIR}" > "$HOME/.zshenv"
${heredoc("$HOME/.zshrc", ZSHRC, "YEN_SD_FILE")}${heredoc(`${SD_DIR}/job/use.lines`, PANE_LINES.join("\n"), "YEN_SD_FILE")}/bin/zsh -n "$HOME/.zshrc"; /bin/zsh -n "${SD_DIR}/job/use.lines"
echo "marker=sd-tools"
`;

function appScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("unsafe digest");
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}"
tar -xzf app.tgz -C "${SD_DIR}/apps"
codesign --verify --deep --strict "${SD_APP}"
echo "verify_id=$(defaults read "${SD_APP}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${SD_APP}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${SD_APP}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${SD_APP}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
echo "marker=sd-app"
`;
}

/** The row's fixture, made by the user the run logs in as; every item is theirs. */
const PLANT = `set -e
test ! -e "$HOME/.local/state/yen"
mkdir -p ${PATHS.logs} ${PATHS.target}
ln -s ${PATHS.target} ${D}/bin
printf 'planted\\n' > ${PATHS.file}
printf 'planted\\n' > ${PATHS.logfile}
chmod 0${PLANTED.file} ${PATHS.file}
chmod 0${PLANTED.logfile} ${PATHS.logfile}
chmod 0${PLANTED.target} ${PATHS.target}
chmod 0${PLANTED.logs} ${PATHS.logs}
chmod 0${PLANTED.dir} ${D}
${modes("before")}echo "marker=sd-plant"
`;

function launchScript(control: boolean): string {
	return `set -e
if pgrep -x yenverify > /dev/null; then echo "app_before=yes"; exit 1; fi
C="$HOME/Library/Application Support/${SD_DOMAIN}"
mkdir -p "$C"
printf '%s\\n' 'macos-dock-drop-behavior = new-window' 'window-save-state = never' 'confirm-close-surface = false' > "$C/config.yen"
defaults write ${SD_DOMAIN} SUEnableAutomaticChecks -bool false
defaults write ${SD_DOMAIN} com.yenchat.yen.persistentSessions -bool ${control ? "false" : "true"}
open -a "${SD_APP}" "${SD_DIR}/work/use"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x yenverify | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
test -n "$pid"
echo "$pid" > "${SD_DIR}/out/app-pid"
echo "marker=sd-launch"
`;
}

/** The pane's answers, then the modes, the sockets, and whether the pane's shell runs under zmx and is still alive. */
const OBSERVE = `O="${SD_DIR}/out"
i=0
while [ ! -s "$O/pane.txt" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done
i=0
while [ ! -e "$O/late.txt" ] && [ $i -lt 600 ]; do sleep 0.1; i=$((i+1)); done
${modes("after")}echo "socket_count=$(find ${D} -maxdepth 1 -type s 2> /dev/null | wc -l | tr -d ' ')"
echo "socket_gow=$(find ${D} -maxdepth 1 -type s \\( -perm -g+w -o -perm -o+w \\) 2> /dev/null | wc -l | tr -d ' ')"
mode=$(cut -d'|' -f1 "$O/pane.txt" 2> /dev/null || true)
spid=$(cut -d'|' -f2 "$O/pane.txt" 2> /dev/null || true)
echo "pane_mode=\${mode:-none}"
if [ -n "$spid" ] && kill -0 "$spid" 2> /dev/null; then echo "shell_alive=yes"; else echo "shell_alive=no"; fi
under=no
p="$spid"
k=0
while [ -n "$p" ] && [ "$p" != 1 ] && [ $k -lt 4 ]; do
  p=$(ps -o ppid= -p "$p" 2> /dev/null | tr -d ' ')
  [ -n "$p" ] || break
  c=$(ps -o comm= -p "$p" 2> /dev/null)
  case "\${c##*/}" in zmx*) under=yes; break ;; esac
  k=$((k+1))
done
echo "shell_under_zmx=$under"
if [ -e "$O/late.txt" ]; then echo "late=yes"; else echo "late=no"; fi
echo "marker=sd-observe"
`;

const END = `pid=$(cat "${SD_DIR}/out/app-pid")
kill -TERM "$pid" 2> /dev/null || true
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended=no"; else echo "ended=yes"; fi
echo "marker=sd-end"
`;

export interface SessionDirStep {
	name: string;
	script: string;
	seconds: number;
}

/** The run's steps after identify and the push of the copy. */
export function sessionDirSteps(appSha: string, run: string): SessionDirStep[] {
	const plan = SD_RUNS[run];
	if (!plan) throw new Error(`no run ${run}`);
	return [
		{ name: "sd-tools", script: TOOLS, seconds: 120 },
		{ name: "sd-app", script: appScript(appSha), seconds: 300 },
		{ name: "sd-plant", script: PLANT, seconds: 60 },
		{ name: "sd-launch", script: launchScript(plan.control), seconds: 120 },
		{ name: "sd-observe", script: OBSERVE, seconds: 180 },
		{ name: "sd-end", script: END, seconds: 120 },
	];
}

// ---- the record and its judgment ----

export interface SessionDirRecord {
	id: string;
	control: boolean;
	copy: { commit: string; version: string; exe_sha256: string };
	steps: Record<string, Record<string, string>>;
}

export interface SessionDirFact {
	fact: string;
	holds: boolean;
	observed: string;
}

const octal = (v: string | undefined): number | null =>
	/^[0-7]{3,4}$/.test(v ?? "") ? Number.parseInt(v as string, 8) : null;

/** True when the mode is known and has no group or other bit. */
const privateMode = (v: string | undefined) => {
	const m = octal(v);
	return m !== null && (m & 0o077) === 0;
};

/** True when both modes are known and `after` has no bit `before` lacked. */
const nothingAdded = (
	before: string | undefined,
	after: string | undefined,
) => {
	const b = octal(before);
	const a = octal(after);
	return a !== null && b !== null && (a & ~b) === 0;
};

/** A value the step printed, or "?" when it printed none. */
const at = (kv: Record<string, string>, key: string) => kv[key] ?? "?";

export function judgeSessionDir(r: SessionDirRecord): SessionDirFact[] {
	const p = r.steps["sd-plant"] ?? {};
	const o = r.steps["sd-observe"] ?? {};
	const changes = ITEMS.map(
		(i) => `${i} ${at(p, `before_${i}`)}->${at(o, `after_${i}`)}`,
	).join(", ");
	const under = o.shell_under_zmx === "yes";
	return [
		{
			fact: "repaired",
			holds: privateMode(o.after_dir) && privateMode(o.after_logs),
			observed: changes,
		},
		{
			fact: "link-skipped",
			holds:
				o.bin_link === "yes" &&
				octal(p.before_target) !== null &&
				o.after_target === p.before_target,
			observed: `bin link ${at(o, "bin_link")}, target ${at(p, "before_target")}->${at(o, "after_target")}`,
		},
		{
			fact: "nothing-added",
			holds: ITEMS.every((i) =>
				nothingAdded(p[`before_${i}`], o[`after_${i}`]),
			),
			observed: changes,
		},
		{
			fact: "session-kept",
			holds: under && o.shell_alive === "yes" && o.late === "yes",
			observed: `under zmx ${at(o, "shell_under_zmx")}, alive ${at(o, "shell_alive")}, late ${at(o, "late")}`,
		},
		{
			fact: "app-modes",
			holds:
				o.pane_mode === "0700" &&
				under &&
				Number(o.socket_count) > 0 &&
				o.socket_gow === "0",
			observed: `session ZMX_DIR_MODE ${at(o, "pane_mode")}, under zmx ${at(o, "shell_under_zmx")}, sockets ${at(o, "socket_count")} with group or other write ${at(o, "socket_gow")}`,
		},
	];
}

/** Why a record does not stand: a wrong run, another commit, a plant that left other modes, a copy not ended by SIGTERM, or a control that did not read the planted modes unchanged without a session. */
export function sessionDirFindings(
	r: SessionDirRecord,
	commit: string,
): string[] {
	const plan = SD_RUNS[r.id];
	if (!plan) return [`${r.id}: no such run`];
	const out: string[] = [];
	if (r.control !== plan.control)
		out.push(`${r.id}: the control mark is wrong`);
	if (r.copy.commit !== commit)
		out.push(
			`${r.id}: the copy carries commit ${r.copy.commit}, not ${commit}`,
		);
	const p = r.steps["sd-plant"] ?? {};
	if (
		p.bin_link !== "yes" ||
		ITEMS.some((i) => p[`before_${i}`] !== PLANTED[i])
	)
		out.push(`${r.id}: the plant did not leave the planted modes`);
	if (r.steps["sd-end"]?.ended !== "yes")
		out.push(`${r.id}: the copy did not end by SIGTERM`);
	if (plan.control) {
		const o = r.steps["sd-observe"] ?? {};
		const unchanged =
			o.after_dir === PLANTED.dir &&
			o.after_logs === PLANTED.logs &&
			o.shell_under_zmx === "no";
		if (!unchanged)
			out.push(
				`${r.id}: the control does not read the planted modes unchanged without a session`,
			);
	}
	return out;
}
