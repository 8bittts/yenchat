// The guest-side steps of one reference or candidate run
// (`_docs/16-rebuild.md` → Reference runs in the guest). Each function returns
// a script that runs inside the guest through `limactl shell ... /bin/sh -s`
// and prints `key=value` step markers; the harness requires each marker.
// Everything a step writes stays in RUN_DIR inside the disposable clone.

import { repliesRcFragment } from "./app-replies";
import {
	PLIST_SHAPE_JS,
	PREFS_DIFF_JS,
	prefsExportScript,
	SNAPSHOT_PL,
	WINDOWS_JS,
} from "./guest-collect";
import { repliesMarkersScript } from "./guest-replies";
import { shellMarkersScript, shellRcFragment } from "./guest-shell";
import {
	frontAppScript,
	grantProbeScript,
	windowFactsScript,
} from "./guest-ui";

export const RUN_DIR = "/Users/Shared/yen-run";
export const APP_PATH = "/Applications/YEN.app";

/** The snapshot roots: the home, the shared temporary folder, the per-user folders and /Users/Shared. */
export const SNAPSHOT_ROOTS = `HOME="$HOME" TMP=/private/tmp DARWIN="$(dirname "$(getconf DARWIN_USER_DIR)")" SHARED=/Users/Shared`;

/** Executables of the developer-tools shim a fresh macOS has in /usr/bin. */
export const SHIM_NAMES = [
	"ar",
	"as",
	"c++",
	"cc",
	"clang",
	"clang++",
	"cmpdylib",
	"dsymutil",
	"g++",
	"gcc",
	"gdb",
	"git",
	"install_name_tool",
	"ld",
	"libtool",
	"lipo",
	"lldb",
	"make",
	"nm",
	"objdump",
	"otool",
	"pip3",
	"python3",
	"ranlib",
	"size",
	"strings",
	"strip",
	"swift",
	"swiftc",
	"xcodebuild",
	"xcrun",
];

/**
 * Each fixture file's size and SHA-256 with the guest home written as
 * `$HOME`, the same normalization `manifestOf` applies, so the pushed fixture
 * can be compared with the committed manifest.
 */
export const NORMALIZED_PL = String.raw`use strict; use warnings; use File::Find; use Digest::SHA;
my $root = shift @ARGV; my $home = $ENV{HOME};
find({ no_chdir => 1, wanted => sub {
  return unless -f $_ && ! -l $_;
  open(my $f, "<", $_) or die "cannot read"; binmode $f; local $/; my $c = <$f>; close $f;
  $c =~ s/\Q$home\E/\$HOME/g;
  print length($c), "\t", Digest::SHA::sha256_hex($c), "\t", substr($_, length($root) + 1), "\n";
} }, $root);
print "END\n";`;

const write = (path: string, text: string, tag: string) =>
	`cat > "${path}" <<'${tag}'\n${text}\n${tag}\n`;

/** Names the sanitizer replaces; printed once, never committed. */
export function identifyScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
echo "home=$HOME"
echo "user=$(id -un)"
echo "host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
echo "hostname=$(hostname)"
echo "darwin_user=$(dirname "$(getconf DARWIN_USER_DIR)")"
echo "macos=$(sw_vers -productVersion)"
echo "build=$(sw_vers -buildVersion)"
echo "marker=identify"
`;
}

/** Install the collector programs into RUN_DIR. */
export function toolsScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
${write(`${RUN_DIR}/snap.pl`, SNAPSHOT_PL, "YEN_PL")}
${write(`${RUN_DIR}/prefs-diff.js`, PREFS_DIFF_JS, "YEN_JS")}
${write(`${RUN_DIR}/plist-shape.js`, PLIST_SHAPE_JS, "YEN_JS")}
${write(`${RUN_DIR}/windows.js`, WINDOWS_JS, "YEN_JS")}
${write(`${RUN_DIR}/normalized.pl`, NORMALIZED_PL, "YEN_PL")}
echo "marker=tools"
`;
}

/** One file tree snapshot, one preference export and one keychain dump, all named `label`. */
export function captureScript(label: string): string {
	if (!/^[a-z0-9-]+$/.test(label)) throw new Error("unsafe capture label");
	const out = `${RUN_DIR}/out`;
	return `set -e
${prefsExportScript(`${RUN_DIR}/prefs-${label}`)}
perl "${RUN_DIR}/snap.pl" "${out}/tree-${label}.txt" "${RUN_DIR}" ${SNAPSHOT_ROOTS}
security dump-keychain > "${out}/keychain-${label}.txt" 2>/dev/null || echo "keychain: \\"none\\"" > "${out}/keychain-${label}.txt"
echo "tree_lines=$(wc -l < "${out}/tree-${label}.txt" | tr -d ' ')"
echo "marker=capture-${label}"
`;
}

/** Install a pushed fixture tarball into the home, after it is proven to be the committed fixture. */
export function fixtureScript(
	buildPath: string,
	tarSha: string,
	overlay: string[],
): string {
	if (!/^\/[A-Za-z0-9._/-]+$/.test(buildPath))
		throw new Error("unsafe build path");
	if (!/^[0-9a-f]{64}$/.test(tarSha)) throw new Error("bad tar digest");
	for (const line of overlay) {
		if (!/^[a-z-]+ = [A-Za-z0-9/._-]+$/.test(line))
			throw new Error(`unsafe config line ${line}`);
	}
	const F = `${RUN_DIR}/fixture`;
	const prefs = "Library/Preferences";
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/fixture.tgz" | cut -d' ' -f1)" = "${tarSha}"
echo "fixture_tar=verified"
mkdir -p "${F}"
tar -xzf "${RUN_DIR}/fixture.tgz" -C "${F}"
grep -rlF "${buildPath}" "${F}" | while IFS= read -r f; do B="${buildPath}" perl -pi -e 's/\\Q$ENV{B}\\E/$ENV{HOME}/g' "$f"; done
echo "fixture_build_path_left=$(grep -rlF "${buildPath}" "${F}" | wc -l | tr -d ' ')"
perl "${RUN_DIR}/snap.pl" "${RUN_DIR}/out/fixture-manifest.txt" "" FIXTURE="${F}"
perl "${RUN_DIR}/normalized.pl" "${F}" > "${RUN_DIR}/out/fixture-normalized.txt"
ditto "${F}" "$HOME"
for d in com.yenchat.yen com.yenchat.yen.debug; do
  rm -f "$HOME/${prefs}/$d.plist"
  defaults import "$d" "${F}/${prefs}/$d.plist"
done
n=0
find "${F}" -type f | while IFS= read -r f; do
  rel=\${f#${F}/}
  case "$rel" in ${prefs}/com.yenchat.yen*.plist) continue ;; esac
  cmp -s "$f" "$HOME/$rel" || echo "copy_mismatch=$rel"
done
echo "prefs_imported=$(defaults read com.yenchat.yen 2>/dev/null | grep -c ' = ' | tr -d ' ')"
${overlay.map((line) => `printf '%s\\n' '${line}' >> "$HOME/Library/Application Support/com.yenchat.yen/config.yen"`).join("\n")}
echo "overlay_lines=${overlay.length}"
echo "marker=fixture"
`;
}

/** Download, verify and install the app under test from a URL, with the expected SHA-256. */
export function installFromUrlScript(url: string, sha: string): string {
	if (!/^https:\/\/[A-Za-z0-9._/-]+\.dmg$/.test(url))
		throw new Error("unsafe artifact URL");
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
curl -fsSL --proto =https -o "${RUN_DIR}/app.dmg" "${url}"
${installDmgBody(sha)}`;
}

/** Install the app under test from a DMG already pushed to RUN_DIR/app.dmg. */
export function installPushedScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
${installDmgBody(sha)}`;
}

function installDmgBody(sha: string): string {
	return `test "$(shasum -a 256 "${RUN_DIR}/app.dmg" | cut -d' ' -f1)" = "${sha}"
echo "dmg_sha256=verified"
echo "quarantine=$(xattr "${RUN_DIR}/app.dmg" | grep -c quarantine || true)"
hdiutil attach -nobrowse -readonly -mountpoint "${RUN_DIR}/mnt" "${RUN_DIR}/app.dmg" > /dev/null
test ! -e "${APP_PATH}"
ditto "${RUN_DIR}/mnt/YEN.app" "${APP_PATH}"
hdiutil detach "${RUN_DIR}/mnt" > /dev/null
echo "gatekeeper=$(spctl -a -t exec "${APP_PATH}" > /dev/null 2>&1 && echo accepted || echo rejected)"
codesign --verify --deep --strict "${APP_PATH}"
echo "codesign=verified"
echo "bundle_id=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleShortVersionString)"
echo "marker=install"
`;
}

/** Write the persistent-sessions preference as a Boolean before launch and read its type back. */
export function sessionsScript(on: boolean): string {
	return `set -e
defaults write com.yenchat.yen com.yenchat.yen.persistentSessions -bool ${on ? "true" : "false"}
echo "sessions_type=$(defaults read-type com.yenchat.yen com.yenchat.yen.persistentSessions | awk '{print $NF}')"
echo "sessions_value=$(defaults read com.yenchat.yen com.yenchat.yen.persistentSessions)"
echo "marker=sessions"
`;
}

/** Wait `seconds` with nothing launched, for the control window. */
export function controlWaitScript(seconds: number): string {
	if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600)
		throw new Error("bad control wait");
	return `sleep ${seconds}\necho "marker=control-wait"\n`;
}

const SAMPLE = (
	name: string,
) => `ps -axww -o pid=,ppid=,comm= > "${RUN_DIR}/out/ps-${name}.txt"
ps -axww -o pid=,args= > "${RUN_DIR}/out/args-${name}.txt"
lsof -nP -U > "${RUN_DIR}/out/lsof-${name}.txt" 2>/dev/null || true
osascript -l JavaScript "${RUN_DIR}/windows.js" > "${RUN_DIR}/out/windows-${name}.txt" 2>/dev/null || echo '{"end":true,"windows":-1}' > "${RUN_DIR}/out/windows-${name}.txt"
`;

/**
 * Launch the installed app by path, record its pid, sample processes,
 * sockets and windows, poll the process table for the developer-tools shim,
 * then end the app by that pid.
 */
export function launchScript(waitSeconds: number, pollSeconds: number): string {
	if (!Number.isInteger(waitSeconds) || waitSeconds < 20 || waitSeconds > 900)
		throw new Error("bad wait");
	if (
		!Number.isInteger(pollSeconds) ||
		pollSeconds < 1 ||
		pollSeconds > waitSeconds
	)
		throw new Error("bad poll");
	const R = RUN_DIR;
	return `set -e
date -u '+%Y-%m-%d %H:%M:%S' > "${R}/out/launch-utc.txt"
date '+%Y-%m-%d %H:%M:%S' > "${R}/launch-local.txt"
( end=$(( $(date +%s) + ${pollSeconds} )); while [ "$(date +%s)" -lt "$end" ]; do echo "@ $(perl -MTime::HiRes=time -e 'printf "%.2f", time')"; ps -axww -o pid=,ppid=,comm=; sleep 0.2; done > "${R}/out/poll.txt" 2>&1 ) &
poller=$!
t0=$(date +%s)
open -a "${APP_PATH}"
echo "open_exit=$?"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
test -n "$pid"
echo "app_pid_recorded=yes"
echo "app_started_seconds=$(( $(date +%s) - t0 ))"
echo "app_executable=$(ps -o comm= -p "$pid")"
echo "app_count=$(pgrep -x yen | wc -l | tr -d ' ')"
exe=$(ps -o comm= -p "$pid")
echo "app_version=$(defaults read "\${exe%/Contents/MacOS/*}/Contents/Info.plist" CFBundleShortVersionString)"
echo "$pid" > "${R}/out/app-pid.txt"
sleep 10; ${SAMPLE("t10")}
sleep $(( ${waitSeconds} / 2 - 10 )); ${SAMPLE("mid")}
sleep $(( ${waitSeconds} - ${waitSeconds} / 2 - 5 )); ${SAMPLE("end")}
alive_before_end=$(kill -0 "$pid" 2>/dev/null && echo yes || echo no)
echo "app_alive_at_end=$alive_before_end"
test "$alive_before_end" = yes
kill -TERM "$pid"
i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid"; echo "ended_by=kill"; else echo "ended_by=term"; fi
sleep 3
${SAMPLE("after")}
wait "$poller" 2>/dev/null || true
echo "poll_samples=$(grep -c '^@ ' "${R}/out/poll.txt" | tr -d ' ')"
echo "marker=launch"
`;
}

const FIRST_PROMPT_DETECT = "ide detect --cached --format env";
const INSTALLED_CLI = `"${APP_PATH}/Contents/Resources/bin/yen"`;
const CHECKOUT_CLI = `"${RUN_DIR}/cli/yen-cli/bin/yen"`;
const IN_HOME = `cd "$HOME"`;
const IN_PROJECT = `mkdir -p "$HOME/probe-project" && : > "$HOME/probe-project/package.json" && cd "$HOME/probe-project"`;

/**
 * The fixed commands the developer-tools probe may run, without the app
 * running: a control, the bundled CLI as the shell integration calls it at
 * the first prompt (in the home folder, which has no project marker, and in
 * a folder with one), and the system python3 and git shims alone. The `-fixed` probes
 * run the same command with the checkout's CLI, which `cliExtractScript`
 * unpacks beside the installed app; the installed bundle stays untouched,
 * because a script in a modified bundle never started in the guest.
 */
export const PROBES: Record<string, string> = {
	control: "/usr/bin/true",
	"ide-detect": `${IN_HOME} && ${INSTALLED_CLI} ${FIRST_PROMPT_DETECT}`,
	"ide-detect-project": `${IN_PROJECT} && ${INSTALLED_CLI} ${FIRST_PROMPT_DETECT}`,
	"ide-detect-fixed": `${IN_HOME} && ${CHECKOUT_CLI} ${FIRST_PROMPT_DETECT}`,
	"ide-detect-fixed-project": `${IN_PROJECT} && ${CHECKOUT_CLI} ${FIRST_PROMPT_DETECT}`,
	python3: "/usr/bin/python3 -c 0",
	git: "/usr/bin/git --version",
	/** The file tests of `DeveloperToolAvailability.gitIsInstalled`; exit 1 means no real git. */
	"git-file-test":
		"/bin/test -L /var/db/xcode_select_link || /bin/test -x /Library/Developer/CommandLineTools/usr/bin/git || /bin/test -x /Applications/Xcode.app/Contents/Developer/usr/bin/git",
};

/** The probes that run the checkout's CLI instead of the installed one. */
export const CLI_PROBES = new Set([
	"ide-detect-fixed",
	"ide-detect-fixed-project",
]);

/**
 * Record, without running any of them, which /usr/bin files are the
 * developer-tools shim: every file with the digest of /usr/bin/git, which is
 * the shim on a Mac without the Command Line Tools. Also record the digest of
 * /usr/bin/find, which the first-prompt project scan runs and which must not
 * be the shim. `usr_bin` is the folder to read (a test points it elsewhere).
 */
export function systemToolsScript(usrBin = "/usr/bin"): string {
	if (!/^\/[A-Za-z0-9_./-]+$/.test(usrBin)) throw new Error("unsafe folder");
	return `set -e
B="${usrBin}"
test -f "$B/git"
test -f "$B/find"
git_sha=$(shasum -a 256 "$B/git" | cut -d' ' -f1)
find_sha=$(shasum -a 256 "$B/find" | cut -d' ' -f1)
echo "git_sha256=$git_sha"
echo "find_sha256=$find_sha"
shims=""
count=0
for f in "$B"/*; do
  [ -f "$f" ] && [ -r "$f" ] || continue
  if [ "$(shasum -a 256 "$f" | cut -d' ' -f1)" = "$git_sha" ]; then
    shims="$shims\${shims:+,}$(basename "$f")"
    count=$((count + 1))
  fi
done
echo "shim_count=$count"
echo "shim_names=$shims"
echo "marker=system-tools"
`;
}

/** The longest a probe command may run before the probe fails. */
export const PROBE_COMMAND_LIMIT_SECONDS = 120;

/**
 * Unpack the pushed CLI archive (`cli.tgz`: the checkout's `yen-cli/bin/yen`,
 * `lib` and `commands`) after checking its digest, prove every unpacked file
 * by digest, and prove the installed bundle still verifies.
 */
export function cliExtractScript(
	archiveSha256: string,
	fileSha256: Record<string, string>,
): string {
	if (!/^[0-9a-f]{64}$/.test(archiveSha256))
		throw new Error("bad CLI archive digest");
	const entries = Object.entries(fileSha256);
	if (entries.length === 0) throw new Error("no CLI file digests to check");
	const checks = entries.map(([path, digest]) => {
		if (!/^(bin\/yen|(lib|commands)\/[A-Za-z0-9_./-]+)$/.test(path))
			throw new Error(`unsafe CLI path ${path}`);
		if (!/^[0-9a-f]{64}$/.test(digest))
			throw new Error(`bad digest for ${path}`);
		return `test "$(shasum -a 256 "$R/${path}" | cut -d' ' -f1)" = "${digest}"`;
	});
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/cli.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
echo "cli_archive=verified"
mkdir "${RUN_DIR}/cli"
tar -xzf "${RUN_DIR}/cli.tgz" -C "${RUN_DIR}/cli"
R="${RUN_DIR}/cli/yen-cli"
test -x "$R/bin/yen"
${checks.join("\n")}
echo "cli_files_checked=${entries.length}"
echo "cli_archive_files=$(find "$R" -type f | wc -l | tr -d ' ')"
codesign --verify --deep --strict "${APP_PATH}"
echo "installed_codesign=verified"
echo "marker=cli"
`;
}

/**
 * Run one probe command in the guest user's home, stopped by SIGALRM after
 * PROBE_COMMAND_LIMIT_SECONDS, and watch for the developer-tools install dialog
 * for `watchSeconds`; prints whether it appeared. With `trace`, every bash
 * script the command starts traces itself through BASH_ENV, and the probe
 * prints the function and line of the last traced steps.
 */
export function probeScript(
	probe: string,
	watchSeconds = 20,
	trace = false,
): string {
	const command = PROBES[probe];
	if (command === undefined) throw new Error(`unknown probe ${probe}`);
	if (command.includes("'"))
		throw new Error("a probe command may not hold a single quote");
	if (!Number.isInteger(watchSeconds) || watchSeconds < 5 || watchSeconds > 120)
		throw new Error("bad watch");
	return `set -e
installer='Install Command Line Developer Tools'
if pgrep -f "$installer" > /dev/null; then echo "installer_before=yes"; exit 1; fi
echo "installer_before=no"
t0=$(perl -MTime::HiRes=time -e 'printf "%.2f", time')
set +e
${
	trace
		? `cat > "${RUN_DIR}/trace-env.sh" <<'TRACE'
PS4='+\${FUNCNAME[0]:-main}:\${LINENO}: '
set -x
TRACE
`
		: ""
}perl -e '${trace ? `$ENV{BASH_ENV}="${RUN_DIR}/trace-env.sh"; ` : ""}alarm shift; exec "/bin/sh", "-c", shift' ${PROBE_COMMAND_LIMIT_SECONDS} '${command}' > "${RUN_DIR}/probe-stdout.txt" 2> "${RUN_DIR}/probe-stderr.txt"
echo "probe_exit=$?"
echo "probe_exports=$(grep -c '^export YEN_PROJECT_' "${RUN_DIR}/probe-stdout.txt" || true)"
echo "probe_identity=$(grep -c "^export YEN_PROJECT_WORKSPACE_IDENTITY='local://" "${RUN_DIR}/probe-stdout.txt" || true)"
echo "probe_stderr_lines=$(wc -l < "${RUN_DIR}/probe-stderr.txt" | tr -d ' ')"
echo "probe_trace_tail=$(grep -o '^+*[A-Za-z0-9_]*:[0-9]*' "${RUN_DIR}/probe-stderr.txt" | tail -8 | tr '\n' ';')"
set -e
seen=""
end=$(( $(date +%s) + ${watchSeconds} ))
while [ -z "$seen" ] && [ "$(date +%s)" -lt "$end" ]; do
  if pgrep -f "$installer" > /dev/null; then seen=$(perl -MTime::HiRes=time -e "printf '%.1f', time - $t0"); else sleep 0.2; fi
done
if [ -n "$seen" ]; then echo "installer_seen=yes"; echo "installer_seen_seconds=$seen"; else echo "installer_seen=no"; fi
echo "marker=probe"
`;
}

/** Everything collected after the app ended, packed to standard output as a gzipped tar. */
export function collectScript(): string {
	const R = RUN_DIR;
	return `set -e
since=$(cat "${R}/launch-local.txt")
log show --style ndjson --info --debug --start "$since" --predicate 'subsystem BEGINSWITH "com.yenchat" OR process == "yen" OR process == "zmx" OR process == "strings" OR process == "xcode-select" OR process == "xcrun" OR process == "Install Command Line Developer Tools" OR eventMessage CONTAINS[c] "/usr/bin/strings" OR eventMessage CONTAINS[c] "CommandLineTools" OR eventMessage CONTAINS[c] "xcode-select"' > "${R}/out/log.ndjson" 2>/dev/null || true
osascript -l JavaScript "${R}/prefs-diff.js" "${R}/prefs-before" "${R}/prefs-after" > "${R}/out/prefs-run.txt"
osascript -l JavaScript "${R}/prefs-diff.js" "${R}/prefs-control" "${R}/prefs-before" > "${R}/out/prefs-control.txt"
set --
for f in "${R}/prefs-after/user~com.yenchat.yen.plist" "$HOME/Library/Saved Application State/com.yenchat.yen.savedState/windows.plist" "$HOME/Library/Saved Application State/com.yenchat.yen.savedState/restorecount.plist"; do [ -f "$f" ] && set -- "$@" "$f"; done
osascript -l JavaScript "${R}/plist-shape.js" "$@" > "${R}/out/plist-shapes.txt"
ls -ln "$HOME/Library/Saved Application State/com.yenchat.yen.savedState" > "${R}/out/saved-state-ls.txt" 2>/dev/null || echo absent > "${R}/out/saved-state-ls.txt"
find "$HOME/.local/state/yen/crash" -type f > "${R}/out/crash-yencrash.txt" 2>/dev/null || true
find "$HOME/Library/Logs/DiagnosticReports" -type f > "${R}/out/crash-ips.txt" 2>/dev/null || true
tar -czf - -C "${R}" out
`;
}

/**
 * The app probes: launch the installed app with one pane and watch for the
 * developer-tools dialog, to see whether the app's own automatic `/usr/bin/git`
 * runs (tab sidebar, split labels) open it. The pane's zsh runs the checkout's
 * CLI for the first-prompt detect, through a recording wrapper that
 * `YEN_BIN_DIR` points at, so the bundled CLI's known `python3` call cannot
 * open the dialog and the installed bundle stays untouched. `folder` is where
 * the pane's shell starts: the home folder, or a folder that holds a `.git`
 * directory. `sidebar` is the tab sidebar's presentation mode: the default
 * transient panel, which stays hidden until the user reveals it, or the
 * docked rail, written to the app's own preference domain before launch.
 */
export interface AppProbe {
	folder: "home" | "repo";
	sidebar: "default" | "persistent";
	/** The persistent-sessions preference the probe writes before launch; unset when absent. */
	sessions?: boolean;
	/** Whether the pane shell records its environment names and identity (`lib/guest-shell.ts`). */
	shell?: boolean;
	/** Whether the pane shell sends the app-reply queries and records the replies (`lib/guest-replies.ts`). */
	replies?: boolean;
}

export const APP_PROBES: Record<string, AppProbe> = {
	"app-home": { folder: "home", sidebar: "default" },
	"app-repo": { folder: "repo", sidebar: "default" },
	"app-repo-sidebar": { folder: "repo", sidebar: "persistent" },
	"app-home-sidebar": { folder: "home", sidebar: "persistent" },
	"app-shell-off": {
		folder: "home",
		sidebar: "default",
		sessions: false,
		shell: true,
	},
	"app-shell-on": {
		folder: "home",
		sidebar: "default",
		sessions: true,
		shell: true,
	},
	"app-replies-off": {
		folder: "home",
		sidebar: "default",
		sessions: false,
		replies: true,
	},
	"app-replies-on": {
		folder: "home",
		sidebar: "default",
		sessions: true,
		replies: true,
	},
};

/** How long an app probe watches after the launch; the sidebar asks git again after 15 s. */
export const APP_PROBE_WATCH_SECONDS = 90;

const PROBE_REPO = `"$HOME/probe-repo"`;
const CLI_WRAPPER_DIR = `${RUN_DIR}/clibin`;

/** The command line an app probe record names; a built app is named as such. */
export function appProbeCommand(
	probe: string,
	app: "release" | "built" = "release",
): string {
	const spec = APP_PROBES[probe];
	if (!spec) throw new Error(`unknown app probe ${probe}`);
	return `open -a ${APP_PATH} (${app === "built" ? "app: tracked host build, " : ""}pane folder: ${spec.folder}, tab sidebar: ${spec.sidebar}, first-prompt CLI: checkout)`;
}

/**
 * Prepare the guest home for one app probe: the recording CLI wrapper, a
 * `.zshrc` that points `YEN_BIN_DIR` at it, marks every prompt with its
 * folder and starts in the probe folder, the `.git` folder for `repo`, and
 * the sidebar preference for `persistent`, read back as written.
 */
export function appHomeScript(probe: string): string {
	const spec = APP_PROBES[probe];
	if (!spec) throw new Error(`unknown app probe ${probe}`);
	const repo =
		spec.folder === "repo"
			? `mkdir -p ${PROBE_REPO}/.git/objects ${PROBE_REPO}/.git/refs/heads
printf 'ref: refs/heads/main\\n' > ${PROBE_REPO}/.git/HEAD
echo "repo_git_dir=$(test -d ${PROBE_REPO}/.git && echo yes || echo no)"
printf '%s\\n' 'cd "$HOME/probe-repo"' >> "$HOME/.zshrc"
`
			: "";
	const sidebar =
		spec.sidebar === "persistent"
			? `defaults write com.yenchat.yen com.yenchat.yen.tabSidebarPresentationMode -string persistent
echo "sidebar_mode=$(defaults read com.yenchat.yen com.yenchat.yen.tabSidebarPresentationMode)"
`
			: `echo "sidebar_mode=$(defaults read com.yenchat.yen com.yenchat.yen.tabSidebarPresentationMode 2>/dev/null || echo unset)"
`;
	const sessions =
		spec.sessions === undefined
			? ""
			: `defaults write com.yenchat.yen com.yenchat.yen.persistentSessions -bool ${spec.sessions ? "true" : "false"}
echo "sessions_type=$(defaults read-type com.yenchat.yen com.yenchat.yen.persistentSessions | awk '{print $NF}')"
echo "sessions_value=$(defaults read com.yenchat.yen com.yenchat.yen.persistentSessions)"
`;
	const shell = spec.shell
		? `cat >> "$HOME/.zshrc" <<'YEN_SHELL'
${shellRcFragment(RUN_DIR)}YEN_SHELL
`
		: "";
	const replies = spec.replies
		? `cat >> "$HOME/.zshrc" <<'YEN_REPLIES'
${repliesRcFragment(RUN_DIR)}YEN_REPLIES
`
		: "";
	return `set -e
test -x "${RUN_DIR}/cli/yen-cli/bin/yen"
mkdir -p "${CLI_WRAPPER_DIR}"
cat > "${CLI_WRAPPER_DIR}/yen" <<'YEN_WRAP'
#!/bin/sh
echo call >> "${RUN_DIR}/cli-calls.txt"
exec "${RUN_DIR}/cli/yen-cli/bin/yen" "$@"
YEN_WRAP
chmod 755 "${CLI_WRAPPER_DIR}/yen"
echo "zshrc_before=$(test -e "$HOME/.zshrc" && echo yes || echo no)"
cat >> "$HOME/.zshrc" <<'YEN_RC'
export YEN_BIN_DIR="${CLI_WRAPPER_DIR}"
_yen_probe_mark() { if [[ "$PWD" == "$HOME" ]]; then print home; elif [[ "$PWD" == "$HOME/probe-repo" ]]; then print repo; else print other; fi >> "${RUN_DIR}/prompts.txt"; }
typeset -ga precmd_functions
precmd_functions+=(_yen_probe_mark)
YEN_RC
${shell}${replies}${repo}${sidebar}${sessions}echo "marker=app-home"
`;
}

/**
 * Read a process poll (blocks of `@ <epoch>` then `pid ppid comm` lines) and
 * print one `trigger_<n>=<seconds>|<name>|<ancestors>|<app descendant>` line
 * for the first sighting of each process whose name is a developer-tools
 * shim, `xcode-select`, `xcrun` or the install dialog. Only base names are
 * printed. Arguments: poll file, launch epoch, app pid; SHIMS lists the names,
 * and DEPTH (default 6) is how many ancestors are walked and printed.
 */
export const TRIGGERS_PL = String.raw`use strict; use warnings;
my ($file, $t0, $app) = @ARGV;
my %watch = map { $_ => 1 } (split(/,/, $ENV{SHIMS} // ""), "xcode-select", "xcrun", "Install Command Line Developer Tools");
open(my $f, "<", $file) or die "no poll file\n";
my (%comm, %ppid, %done, @block); my $t = 0; my $n = 0; my $samples = 0;
sub base { my $c = shift; $c =~ s{^.*/}{}; $c =~ s/^-//; return $c; }
sub report {
  for my $pid (@block) {
    my $name = base($comm{$pid});
    next unless $watch{$name} && !$done{$pid}++;
    my $p = $ppid{$pid}; my $under = "no"; my @chain;
    for (1 .. ($ENV{DEPTH} // 6)) { last unless defined $p && $p > 1; $under = "yes" if $p == $app; push @chain, base($comm{$p} // "?"); $p = $ppid{$p}; }
    $n++; printf "trigger_%d=%.1f|%s|%s|%s\n", $n, $t - $t0, $name, join("<", @chain) || "none", $under;
  }
  @block = ();
}
while (my $line = <$f>) {
  chomp $line;
  if ($line =~ /^@ ([0-9.]+)$/) { report(); $t = $1; $samples++; next; }
  next unless $line =~ /^\s*(\d+)\s+(\d+)\s+(.+)$/;
  $comm{$1} = $3; $ppid{$1} = $2; push @block, $1;
}
report();
print "poll_samples=$samples\ntriggers=$n\nEND\n";`;

/**
 * Read the unified log of an app watch (`log show --style syslog`) and print
 * one `xcselect_<n>=<seconds>|<requester>|<parent>` line for each Command
 * Line Tools install request that `libxcselect` logs when a developer-tools
 * shim runs, where `<parent>` is `app` when the requester's parent pid is
 * the app's pid. Arguments: log file, launch epoch, app pid.
 */
export const XCSELECT_PL = String.raw`use strict; use warnings; use Time::Local;
my ($file, $t0, $app) = @ARGV;
open(my $f, "<", $file) or die "no log file\n";
my ($n, $from_app) = (0, 0);
while (my $line = <$f>) {
  next unless $line =~ /^(\d+)-(\d+)-(\d+) (\d+):(\d+):(\d+(?:\.\d+)?)([-+])(\d\d)(\d\d)\s+\S+\s+([^\[]+)\[(\d+)\]: \(libxcselect\.dylib\).*installation request from .*\(PID \d+\), parent process .*\(parent PID (\d+)\)/;
  my $epoch = timegm(0, $5, $4, $3, $2 - 1, $1) + $6 - ($7 eq "-" ? -1 : 1) * ($8 * 3600 + $9 * 60);
  my $parent = $12 == $app ? "app" : "other";
  $from_app++ if $parent eq "app";
  $n++; printf "xcselect_%d=%.1f|%s|%s\n", $n, $epoch - $t0, $10, $parent;
}
print "xcselect_requests=$n\nxcselect_from_app=$from_app\nEND\n";`;

/**
 * Read a process table (`pid ppid comm` lines) and print the base names of
 * the app's descendants in pid order (`app_tree`), whether one of them is a
 * zsh (`pane_shell`, the pane's login shell) and how many there are.
 * Arguments: table file, app pid (0 when the app never started).
 */
export const TREE_PL = String.raw`use strict; use warnings;
my ($file, $app) = @ARGV;
open(my $f, "<", $file) or die "no table\n";
my (%comm, %ppid);
while (my $line = <$f>) { next unless $line =~ /^\s*(\d+)\s+(\d+)\s+(.+)$/; $comm{$1} = $3; $ppid{$1} = $2; }
sub base { my $c = shift; $c =~ s{^.*/}{}; $c =~ s/^-//; return $c; }
my @names;
for my $pid (sort { $a <=> $b } keys %comm) {
  my $p = $ppid{$pid}; my $under = 0;
  for (1 .. 8) { last unless defined $p && $p > 1; if ($p == $app) { $under = 1; last; } $p = $ppid{$p}; }
  push @names, base($comm{$pid}) if $under && $app > 0;
}
printf "app_descendants=%d\napp_tree=%s\npane_shell=%s\nEND\n", scalar(@names), join(",", @names), (grep { $_ eq "zsh" } @names) ? "yes" : "no";`;

/**
 * Launch the installed app by path with the probe home in place, record its
 * pid, poll the process table every 0.1 s, watch for the developer-tools
 * dialog for `watchSeconds`, then end the app by that pid. Prints whether the
 * dialog appeared, the seconds from launch, each shim process sighted with
 * its ancestors, the prompts the pane's shell marked and the CLI calls the
 * wrapper recorded; keeps the poll and the related unified-log lines in
 * RUN_DIR for the harness to copy to scratch.
 */
export function appWatchScript(
	watchSeconds = APP_PROBE_WATCH_SECONDS,
	requireAlive = true,
): string {
	if (
		!Number.isInteger(watchSeconds) ||
		watchSeconds < 30 ||
		watchSeconds > 300
	)
		throw new Error("bad app watch");
	const R = RUN_DIR;
	// A built app that has never run anywhere may fail to start or die: then
	// the watch records it and goes on, instead of failing the step.
	const needPid = requireAlive
		? `test -n "$pid"\necho "app_pid_recorded=yes"`
		: `if [ -n "$pid" ]; then echo "app_pid_recorded=yes"; else echo "app_pid_recorded=no"; fi`;
	return `set -e
installer='Install Command Line Developer Tools'
if pgrep -f "$installer" > /dev/null; then echo "installer_before=yes"; exit 1; fi
echo "installer_before=no"
if pgrep -x yen > /dev/null; then echo "app_before=yes"; exit 1; fi
${write(`${R}/triggers.pl`, TRIGGERS_PL, "YEN_PL")}
${write(`${R}/xcselect.pl`, XCSELECT_PL, "YEN_PL")}
log_start=$(date '+%Y-%m-%d %H:%M:%S')
t0=$(perl -MTime::HiRes=time -e 'printf "%.2f", time')
( end=$(( $(date +%s) + ${watchSeconds} + 5 )); while [ "$(date +%s)" -lt "$end" ]; do echo "@ $(perl -MTime::HiRes=time -e 'printf "%.2f", time')"; ps -axww -o pid=,ppid=,comm=; sleep 0.1; done > "${R}/app-poll.txt" 2>&1 ) &
poller=$!
${frontAppScript("before")}open -a "${APP_PATH}" 2> "${R}/open-stderr.txt" || echo "open_failed=yes"
echo "open_stderr_lines=$(wc -l < "${R}/open-stderr.txt" | tr -d ' ')"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
${needPid}
echo "app_executable=$(if [ -n "$pid" ]; then ps -o comm= -p "$pid"; fi)"
echo "app_count=$(pgrep -x yen | wc -l | tr -d ' ')"
seen=""
end=$(( $(perl -e "print int($t0)") + ${watchSeconds} ))
while [ "$(date +%s)" -lt "$end" ]; do
  if [ -z "$seen" ] && pgrep -f "$installer" > /dev/null; then seen=$(perl -MTime::HiRes=time -e "printf '%.1f', time - $t0"); fi
  sleep 0.5
done
if [ -n "$seen" ]; then echo "installer_seen=yes"; echo "installer_seen_seconds=$seen"; else echo "installer_seen=no"; fi
alive=$( [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && echo yes || echo no)
echo "app_alive_at_end=$alive"
${requireAlive ? 'test "$alive" = yes\n' : ""}ps -axww -o pid=,ppid=,comm= > "${R}/app-tree.txt"
${write(`${R}/tree.pl`, TREE_PL, "YEN_PL")}
perl "${R}/tree.pl" "${R}/app-tree.txt" "\${pid:-0}" | grep -v '^END$'
osascript -l JavaScript "${R}/windows.js" > "${R}/app-windows.txt" 2>/dev/null || true
echo "app_windows=$(grep -c "pid.:\${pid:-0},.layer.:0," "${R}/app-windows.txt" || true)"
${windowFactsScript(R)}${frontAppScript("after")}if [ "$alive" = yes ]; then
kill -TERM "$pid"
i=0; while kill -0 "$pid" 2>/dev/null && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$pid" 2>/dev/null; then kill -KILL "$pid"; echo "ended_by=kill"; else echo "ended_by=term"; fi
else echo "ended_by=none"; fi
wait "$poller" 2>/dev/null || true
sleep 2
echo "crash_yencrash=$(find "$HOME/.local/state/yen/crash" -type f -name '*.yencrash' 2>/dev/null | wc -l | tr -d ' ')"
echo "crash_ips=$(find "$HOME/Library/Logs/DiagnosticReports" -type f -iname 'yen*' 2>/dev/null | wc -l | tr -d ' ')"
echo "crash_ips_all=$(find "$HOME/Library/Logs/DiagnosticReports" -type f 2>/dev/null | wc -l | tr -d ' ')"
log show --style syslog --info --start "$log_start" --predicate 'process == "yen" OR subsystem BEGINSWITH "com.yenchat"' > "${R}/app-yen-log.txt" 2>/dev/null || true
echo "yen_log_lines=$(grep -c . "${R}/app-yen-log.txt" || true)"
SHIMS="${SHIM_NAMES.join(",")}" perl "${R}/triggers.pl" "${R}/app-poll.txt" "$t0" "$pid" | grep -v '^END$'
echo "prompts=$(if [ -f "${R}/prompts.txt" ]; then wc -l < "${R}/prompts.txt" | tr -d ' '; else echo 0; fi)"
echo "prompt_folders=$(sort -u "${R}/prompts.txt" 2>/dev/null | tr '\\n' ',' )"
${shellMarkersScript(R)}${repliesMarkersScript(R)}echo "cli_calls=$(if [ -f "${R}/cli-calls.txt" ]; then wc -l < "${R}/cli-calls.txt" | tr -d ' '; else echo 0; fi)"
log show --style syslog --info --debug --start "$log_start" --predicate 'process == "xcode-select" OR process == "xcrun" OR process == "git" OR process == "Install Command Line Developer Tools" OR eventMessage CONTAINS[c] "CommandLineTools" OR eventMessage CONTAINS[c] "xcode-select" OR eventMessage CONTAINS[c] "/usr/bin/git" OR eventMessage CONTAINS[c] "installondemand"' > "${R}/app-log.txt" 2>/dev/null || true
echo "log_lines=$(grep -c . "${R}/app-log.txt" || true)"
perl "${R}/xcselect.pl" "${R}/app-log.txt" "$t0" "$pid" | grep -v '^END$'
${grantProbeScript(R)}echo "marker=app-watch"
`;
}
