// The guest side and the judge of the update rehearsal (`_docs/16-rebuild.md`
// → Update rehearsal): a released YEN takes 2.000 through its own updater from
// a server inside the clone. Each run is a list of steps, and each step holds
// the markers it must print, so the run and the judge read one list. A step
// runs through `limactl shell ... /bin/sh -s` and prints `key=value` lines.

import { SUDO_FROM_FILE } from "../18-guest-setup";
import { APP_PATH, need, RUN_DIR } from "./guest-run";
import {
	dwellScript,
	launchAppScript,
	readyScript,
	SV_DIR,
	sampleScript,
	survivalRcFragment,
	trapScript,
} from "./guest-survival";
import {
	crashCountScript,
	quitAppScript,
	showConfigScript,
	upHomeScript,
} from "./guest-upgrade";
import { buildOf, type Feed } from "./rehearsal-release";

export const REHEARSAL_KIND = "update-rehearsal";
export const RH_DIR = `${RUN_DIR}/rh`;
const FEED_URL = "https://yen.chat/stable/appcast.xml";
const PANE_SECONDS = 120;
/** How long an update that must not install is watched after its download. */
const REFUSED_SECONDS = 60;
const STAGED_SECONDS = 300;
/** How long the person of `ur-click` or `ur-next` has. */
const PERSON_SECONDS = 1500;

const LABEL = /^[a-z0-9-]{1,40}$/;
const SHA = /^[0-9a-f]{64}$/;

/**
 * Each pane shell runs one command at its first prompt and adds
 * `<pid> <TERM> <YEN_VERSION> <what the command printed> <folder>` to
 * `panes.txt`. The first shell also carries the live-session proof.
 */
export function rehearsalHomeScript(): string {
	return `set -e
mkdir -p "${RH_DIR}/work"
cat >> "$HOME/.zshrc" <<'YEN_RH'
_yen_rh_first() {
  precmd_functions=(\${precmd_functions:#_yen_rh_first})
  print -r -- "$$ \${TERM:-none} \${YEN_VERSION:-none} $(/bin/echo ran) \${PWD:t}" >> "${RH_DIR}/panes.txt"
}
typeset -ga precmd_functions
precmd_functions+=(_yen_rh_first)
${survivalRcFragment()}YEN_RH
echo "marker=rh-home"
`;
}

/** Whether the clone has developer tools, without starting a shim that would ask to install them. */
export function developerToolsScript(): string {
	return `set -e
if [ -e /var/db/xcode_select_link ] || [ -e /Library/Developer/CommandLineTools ] || [ -e /Applications/Xcode.app ]; then echo "developer_tools=present"; else echo "developer_tools=absent"; fi
echo "marker=rh-devtools"
`;
}

const CERT_CONF = `[req]
distinguished_name=dn
[dn]
[root]
basicConstraints=critical,CA:TRUE
keyUsage=critical,keyCertSign
[leaf]
basicConstraints=critical,CA:FALSE
extendedKeyUsage=serverAuth
subjectAltName=DNS:yen.chat`;

/** Make a root and a certificate for `yen.chat` in `dir`; the root's key is deleted at once. */
export function certificateScript(dir: string): string {
	return `cd "${dir}"
cat > cert.conf <<'YEN_CONF'
${CERT_CONF}
YEN_CONF
/usr/bin/openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 30 -config cert.conf -extensions root -subj "/CN=YEN rehearsal" -keyout root.key -out root.pem
/usr/bin/openssl req -newkey rsa:2048 -nodes -sha256 -config cert.conf -subj "/CN=yen.chat" -keyout key.pem -out leaf.csr
/usr/bin/openssl x509 -req -in leaf.csr -CA root.pem -CAkey root.key -CAcreateserial -days 30 -sha256 -extfile cert.conf -extensions leaf -out cert.pem
/bin/rm root.key
`;
}

/** The bytes the system's own loader gets for the feed URL, which needs the redirect and the trust. */
const FETCH_JS = `ObjC.import("Foundation"); const d = $.NSData.dataWithContentsOfURL($.NSURL.URLWithString("${FEED_URL}")); d.isNil() ? "none" : String(d.length)`;

/** The folder of the guest base that holds the certificate a person trusted. */
export const REHEARSAL_CA = "$HOME/yen-rehearsal";

/**
 * Unpack the server, check that the base is trusted, point `yen.chat` at the
 * clone, start the server and read the feed the way an app would.
 */
export function serverScript(toolsSha256: string, feedBytes: number): string {
	need(SHA.test(toolsSha256), "tools digest");
	need(Number.isInteger(feedBytes) && feedBytes > 0, "feed size");
	return `set -e
echo "server_step=unpack"
test "$(shasum -a 256 "${RUN_DIR}/tools.tgz" | cut -d' ' -f1)" = "${toolsSha256}"
tar -xzf "${RUN_DIR}/tools.tgz" -C "${RH_DIR}"
echo "server_step=certificate"
cp "${REHEARSAL_CA}/cert.pem" "${REHEARSAL_CA}/key.pem" "${RH_DIR}/"
echo "server_step=trust"
security verify-cert -c "${RH_DIR}/cert.pem" -p ssl -s yen.chat
echo "trusted=yes"
echo "server_step=password"
${SUDO_FROM_FILE}
echo "server_step=redirect"
printf '127.0.0.1 yen.chat\\n::1 yen.chat\\n' | sudo tee -a /etc/hosts > /dev/null
sudo dscacheutil -flushcache
echo "server_step=start"
sudo /bin/sh -c 'nohup "${RH_DIR}/bun" "${RH_DIR}/server.ts" "${RH_DIR}" 443 > "${RH_DIR}/server.txt" 2>&1 < /dev/null &'
sudo -k
i=0
while [ ! -s "${RH_DIR}/server.pid" ] && [ $i -lt 40 ]; do sleep 0.5; i=$((i+1)); done
echo "resolves=$(dscacheutil -q host -a name yen.chat | grep -c '^ip_address: 127.0.0.1$' || true)"
echo "server_step=read"
got=$(osascript -l JavaScript -e '${FETCH_JS}' 2> /dev/null || echo error)
echo "feed_read=$([ "$got" = "${feedBytes}" ] && echo whole || echo "$got")"
echo "marker=rh-server"
`;
}

/** The facts of the bundle at `app`; its manifest covers each path, kind, mode, size and digest. */
function bundleFacts(app: string, label: string): string {
	const list = `${RH_DIR}/manifest-${label}.txt`;
	const plist = `${app}/Contents/Info.plist`;
	return `perl "${RUN_DIR}/snap.pl" "${list}" "" APP="${app}"
echo "manifest=$(shasum -a 256 "${list}" | cut -d' ' -f1)"
echo "entries=$(grep -c '^[DFL]' "${list}")"
echo "unread=$(awk -F'\\t' '$1 == "E" || $4 == "large" || $4 == "unreadable"' "${list}" | wc -l | tr -d ' ')"
echo "version=$(defaults read "${plist}" CFBundleShortVersionString)"
echo "build=$(defaults read "${plist}" CFBundleVersion)"
echo "bundle_id=$(defaults read "${plist}" CFBundleIdentifier)"
echo "public_key=$(defaults read "${plist}" SUPublicEDKey)"
echo "team=$(codesign -dv "${app}" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
echo "codesign=$(codesign --verify --deep --strict "${app}" > /dev/null 2>&1 && echo verified || echo failed)"
echo "gatekeeper=$(spctl -a -t exec "${app}" > /dev/null 2>&1 && echo accepted || echo rejected)"
`;
}

/** The facts of the app inside the archive that ships, read from the mounted image. */
export function archiveScript(name: string, sha: string): string {
	need(/^yen-\d{4}\.dmg$/.test(name), "archive name");
	need(SHA.test(sha), "archive digest");
	const mount = `${RH_DIR}/mnt`;
	return `set -e
test "$(shasum -a 256 "${RH_DIR}/files/${name}" | cut -d' ' -f1)" = "${sha}"
hdiutil attach -nobrowse -readonly -mountpoint "${mount}" "${RH_DIR}/files/${name}" > /dev/null
${bundleFacts(`${mount}/YEN.app`, "archive")}hdiutil detach "${mount}" > /dev/null
echo "marker=rh-archive"
`;
}

/** Wait until no installer runs, then the facts of the installed app. */
export function installedScript(label: string): string {
	need(LABEL.test(label), "label");
	return `set -e
sleep 5
i=0
while pgrep -x Autoupdate > /dev/null && [ $i -lt 120 ]; do sleep 1; i=$((i+1)); done
echo "installer_running=$(pgrep -x Autoupdate > /dev/null && echo yes || echo no)"
${bundleFacts(APP_PATH, label)}echo "marker=rh-installed-${label}"
`;
}

/** Serve `feed` from now on and make the next launch's check due, while no app runs. */
export function feedScript(label: string, feed: Feed): string {
	need(LABEL.test(label), "label");
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
echo ${feed} > "${RH_DIR}/mode"
defaults delete com.yenchat.yen SULastCheckTime 2> /dev/null || true
touch "${RH_DIR}/requests.txt" 2> /dev/null || true
date '+%Y-%m-%d %H:%M:%S' > "${RH_DIR}/since.txt"
wc -l < "${RH_DIR}/requests.txt" | tr -d ' ' > "${RH_DIR}/base.txt"
echo "marker=rh-feed-${label}"
`;
}

/** Open a pane in its own folder through LaunchServices and wait for its shell's command. */
export function paneScript(label: string, seconds = PANE_SECONDS): string {
	need(LABEL.test(label), "label");
	return `set -e
mkdir "${RH_DIR}/work/${label}"
open -a "${APP_PATH}" "${RH_DIR}/work/${label}"
line=""
i=0
while [ -z "$line" ] && [ $i -lt ${seconds * 2} ]; do line=$(grep ' ${label}$' "${RH_DIR}/panes.txt" 2> /dev/null | head -1 || true); [ -n "$line" ] || sleep 0.5; i=$((i+1)); done
read pid term version ran folder <<EOL
$line
EOL
echo "pane_seconds=$((i / 2))"
echo "pane_term=\${term:-none}"
echo "pane_version=\${version:-none}"
echo "pane_command=\${ran:-none}"
echo "marker=rh-pane-${label}"
`;
}

/** Shell functions over what the server sent to Sparkle since the step's feed was set. */
const SERVED = `served() { tail -n +$(( $(cat "${RH_DIR}/base.txt") + 1 )) "${RH_DIR}/requests.txt" | grep ' sparkle$' || true; }
delivered() { served | awk '$2 ~ /[.]delta$/ {d=1} $2 ~ /[.]dmg$/ {f=1} END {print d && f ? "delta-then-full" : d ? "delta" : f ? "full" : "none"}'; }`;

/**
 * Watch the app's updater until it has the update staged for the next quit,
 * until `seconds` passed since it asked for a file, or for `limit` seconds.
 * Counts what the server sent to Sparkle and what Sparkle said about it.
 */
export function outcomeScript(
	label: string,
	seconds: number,
	limit = 600,
): string {
	need(LABEL.test(label), "label");
	need(Number.isInteger(seconds) && seconds > 0 && seconds <= 600, "wait");
	const log = `${RH_DIR}/sparkle-${label}.txt`;
	return `set -e
said() { grep -c "$1" "${log}" || true; }
${SERVED}
asked() { served | grep -Ec "$1" || true; }
staged=no
start=$(date +%s)
first=""
while :; do
  now=$(date +%s)
  [ $((now - start)) -lt ${limit} ] || break
  [ -z "$first" ] || [ $((now - first)) -lt ${seconds} ] || break
  log show --style compact --info --start "$(cat "${RH_DIR}/since.txt")" --predicate 'subsystem == "org.sparkle-project.Sparkle" OR (process == "yen" AND eventMessage CONTAINS "installed silently")' > "${log}" 2> /dev/null || true
  if [ "$(said 'installed silently')" != 0 ]; then staged=yes; break; fi
  if [ -z "$first" ] && [ "$(asked '\\.(dmg|delta) ')" != 0 ]; then first=$(date +%s); fi
  sleep 5
done
echo "staged=$staged"
echo "outcome_seconds=$(( $(date +%s) - start ))"
echo "feed_requests=$(asked ' feed 200 ')"
echo "archive_requests=$(asked '\\.dmg 200 ')"
echo "delta_requests=$(asked '\\.delta 200 ')"
echo "delivered=$(delivered)"
echo "signature_accepted=$(said 'EdDSA signature is correct')"
echo "signature_refused=$(said 'EdDSA signature does not match')"
echo "marker=rh-outcome-${label}"
`;
}

/** Interrupt the install: end the one installer that waits for the app to quit. */
export function killInstallerScript(): string {
	return `set -e
pid=$(pgrep -x Autoupdate || true)
if [ -z "$pid" ]; then echo "stopped=no installer"; exit 1; fi
test "$(printf '%s\\n' "$pid" | wc -l | tr -d ' ')" = 1
case "$(ps -o comm= -p "$pid")" in *org.sparkle-project.Sparkle*|*Sparkle.framework*) ;; *) echo "stopped=not the installer"; exit 1 ;; esac
kill -KILL "$pid"
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 20 ]; do sleep 0.5; i=$((i+1)); done
echo "installer_ended=$(kill -0 "$pid" 2> /dev/null && echo no || echo yes)"
echo "marker=rh-kill"
`;
}

/**
 * Wait for the person: the update installs and Sparkle starts the new app
 * itself. A line each 15 s keeps the connection open.
 */
export function personScript(
	version: string,
	seconds = PERSON_SECONDS,
): string {
	const build = buildOf(version);
	return `set -e
${SERVED}
old=$(cat "${SV_DIR}/app-pid.txt")
new=""
start=$(date +%s)
i=0
while [ -z "$new" ] && [ $(( $(date +%s) - start )) -lt ${seconds} ]; do
  sleep 1; i=$((i+1))
  [ $((i % 15)) != 0 ] || echo "waited=$i"
  [ "$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleVersion 2> /dev/null || true)" = "${build}" ] || continue
  new=$(pgrep -x yen | grep -vx "$old" | head -1 || true)
done
echo "relaunched=$([ -n "$new" ] && echo yes || echo no)"
test -n "$new"
echo "app_count=$(pgrep -x yen | wc -l | tr -d ' ')"
echo "app_executable=$(ps -o comm= -p "$new")"
echo "delivered=$(delivered)"
echo "$new" > "${SV_DIR}/app-pid.txt"
echo "marker=rh-person"
`;
}

/** Dialogs that a broken or refused update opens. */
const UPDATE_DIALOGS = "SecurityAgent|CoreServicesUIAgent|Problem Reporter";
/** macOS gives an owner's name in 30 characters, which cuts the installer's. */
const SYSTEM_DIALOGS = `${UPDATE_DIALOGS}|UserNotificationCenter|universalAccessAuthWarn|Install Command Line Developer[^"]*`;

/** The layers from a floating panel to a modal alert, and the one of the Configuration Errors window. */
const ABOVE = "[1-9]|1[0-9]|2[0-3]|101";

/**
 * List the windows on the screen. Counts the dialogs of the system, those
 * that an update can cause and, against the list of an earlier step, those of
 * a process that had none then. Counts YEN's windows too; a sheet is one of
 * them, so their sizes are printed.
 */
export function windowsScript(label: string, since?: string): string {
	need(LABEL.test(label), "label");
	need(since === undefined || LABEL.test(since), "label");
	const list = `${RH_DIR}/windows-${label}.txt`;
	const owners = `sed -nE 's/.*"owner":"(${SYSTEM_DIALOGS})","pid":([0-9]+),.*/\\2 \\1/p'`;
	const news = since
		? `earlier="${RH_DIR}/windows-${since}.txt"
test -f "$earlier"
${owners} "$earlier" > "${RH_DIR}/dialogs-${since}.txt"
echo "new_dialogs=$(${owners} "${list}" | grep -vxcFf "${RH_DIR}/dialogs-${since}.txt" || true)"
`
		: "";
	return `set -e
osascript -l JavaScript "${RUN_DIR}/windows.js" > "${list}"
test "$(grep -c '"end":true' "${list}")" = 1
app=$(pgrep -x yen | head -1 || true)
own() { grep -E '"pid":'"\${app:-0}"',"layer":('"$1"'),' "${list}" || true; }
facts() { sed -E 's/.*"owner":"([^"]*)".*"layer":(-?[0-9]+),.*"width":([0-9]+),"height":([0-9]+).*/\\1:\\2:\\3x\\4/' | paste -sd, -; }
echo "system_dialogs=$(${owners} "${list}" | wc -l | tr -d ' ')"
echo "update_dialogs=$(${owners} "${list}" | grep -Ec ' (${UPDATE_DIALOGS})$' || true)"
echo "dialogs=$(grep -E '"owner":"(${SYSTEM_DIALOGS})",' "${list}" | facts)"
${news}echo "app_windows=$(own 0 | grep -c . || true)"
echo "app_window_sizes=$(own 0 | facts | sed 's/[^,]*:0://g')"
echo "app_dialogs=$(own "${ABOVE}" | grep -c . || true)"
echo "app_dialog_windows=$(own "${ABOVE}" | facts)"
echo "marker=rh-windows-${label}"
`;
}

/** Every text file the steps left, on standard output; the keys stay behind. */
export function logsScript(): string {
	return `cd "${RUN_DIR}"
find rh sv -type f -name '*.txt' | tar -czf - -T -
`;
}

type Markers = Record<string, string>;
export type Seen = Record<string, Markers>;
type Want = string | ((value: string, seen: Seen) => boolean);

export interface RehearsalStep {
	name: string;
	script: string | ((seen: Seen) => string);
	seconds: number;
	want: Record<string, Want>;
	/** What a person must do while the step waits. */
	person?: string;
	/** Keep a picture of the clone's screen after the step. */
	picture?: boolean;
}

/** What a run is given: the release it takes and the app it starts from. */
export interface Inputs {
	/** Historical runs lack the digest of the original appcast. */
	appcast_sha256?: string;
	version: string;
	archive: { name: string; sha256: string };
	/** The digest of each delta of the feed, by the build it starts from. */
	deltas: Record<string, string>;
	tools: { sha256: string; feed_bytes: number };
}

const at = (seen: Seen, step: string, key: string) => seen[step]?.[key];
const some: Want = (v) => Number(v) > 0;
const EXE = `${APP_PATH}/Contents/MacOS/yen`;

const LAUNCHED = {
	app_before: "no",
	open_exit: "0",
	app_count: "1",
	app_executable: EXE,
};

const launch = (index: number): RehearsalStep => ({
	name: `sv-launch-${index}`,
	script: launchAppScript(index),
	seconds: 120,
	want: LAUNCHED,
});

const pane = (label: string, version?: string): RehearsalStep => ({
	name: `rh-pane-${label}`,
	script: paneScript(label),
	seconds: PANE_SECONDS + 60,
	want: {
		pane_command: "ran",
		pane_term: "xterm-yen",
		...(version ? { pane_version: version } : {}),
	},
});

const quit = (label: string): RehearsalStep => ({
	name: `up-quit-${label}`,
	script: quitAppScript(label),
	seconds: 200,
	want: { ended_by: "quit" },
});

/** The installed app is, path by path and byte by byte, the bundle another step read. */
const installed = (label: string, same?: string): RehearsalStep => ({
	name: `rh-installed-${label}`,
	script: installedScript(label),
	seconds: 300,
	want: {
		installer_running: "no",
		codesign: "verified",
		gatekeeper: "accepted",
		unread: "0",
		entries: some,
		...(same
			? {
					manifest: (v: string, seen: Seen) => v === at(seen, same, "manifest"),
				}
			: {}),
	},
});

/** Serve a feed, launch, and open a pane, or 2 in the run's first launch. */
const begin = (index: number, label: string, feed: Feed): RehearsalStep[] => [
	{
		name: `rh-feed-${label}`,
		script: feedScript(label, feed),
		seconds: 60,
		want: {},
	},
	launch(index),
	pane(label),
	...(index === 1 ? [pane("second")] : []),
];

/** One served feed from launch to quit, with the updater at work between. */
const round = (
	index: number,
	label: string,
	feed: Feed,
	want: Record<string, Want>,
	middle: RehearsalStep[] = [],
): RehearsalStep[] => [
	...begin(index, label, feed),
	{
		name: `rh-outcome-${label}`,
		script: outcomeScript(
			label,
			want.staged === "yes" ? STAGED_SECONDS : REFUSED_SECONDS,
		),
		seconds: 1500,
		want: { feed_requests: some, ...want },
	},
	...middle,
	quit(label),
];

const ready: RehearsalStep = {
	name: "sv-ready",
	script: readyScript(),
	seconds: 200,
	want: { set_session: "present" },
};
const sample = (label: string, want: Record<string, Want>): RehearsalStep => ({
	name: `sv-sample-${label}`,
	script: sampleScript(label),
	seconds: 120,
	want,
});

/** The new app after the update: it is the shipped one, runs, and shows no error. */
function afterwards(
	version: string,
	started: RehearsalStep[],
	session: boolean,
	since: "before" | "old" = "old",
): RehearsalStep[] {
	const old: RehearsalStep = {
		name: "rh-windows-old",
		script: windowsScript("old"),
		seconds: 60,
		want: { update_dialogs: "0" },
	};
	return [
		...(since === "old" ? [old] : []),
		...started,
		pane("new", version),
		{
			name: "sv-dwell-new",
			script: dwellScript("new"),
			seconds: 120,
			want: {},
		},
		{
			name: "rh-windows-new",
			picture: true,
			script: windowsScript("new", since),
			seconds: 60,
			want: {
				app_windows: some,
				app_dialogs: "0",
				new_dialogs: "0",
			},
		},
		{
			name: "up-show-config",
			script: showConfigScript(),
			seconds: 60,
			want: { show_config_exit: "0" },
		},
		...(session
			? [
					sample("after", {}),
					{
						name: "sv-trap-after",
						script: (seen: Seen) =>
							trapScript(
								"after",
								Number(at(seen, "sv-sample-before", "shell_start")),
							),
						seconds: 60,
						// The old session may end; while it lives, it must answer.
						want: {
							trap_answered: (v: string, seen: Seen) =>
								v === "yes" ||
								at(seen, "sv-sample-after", "shell_alive") === "no",
						},
					},
				]
			: []),
		quit("new"),
		{
			name: "up-crash-after",
			script: crashCountScript("after"),
			seconds: 60,
			want: {
				crash_records: (v, seen) =>
					v === at(seen, "up-crash-before", "crash_records"),
			},
		},
	];
}

const beforeSteps: RehearsalStep[] = [
	{
		name: "up-crash-before",
		script: crashCountScript("before"),
		seconds: 60,
		want: {},
	},
	{
		name: "rh-windows-before",
		script: windowsScript("before"),
		seconds: 60,
		want: { system_dialogs: "0" },
	},
];

export interface RunSpec {
	/** The released version the run starts from; none installs the new app itself. */
	from: string | null;
	/** The config's `auto-update`; without one an empty home shows YEN's default. */
	autoUpdate: "download" | "check" | null;
	fixture: "current" | "fresh";
}

export const updateLine = ({ autoUpdate }: RunSpec): string[] =>
	autoUpdate ? [`auto-update = ${autoUpdate}`] : [];

/** A release older than the upgrade floor, and the first one that needs macOS 27. */
export const OLD_RELEASE = {
	version: "1.284",
	sha256: "0faae5b8373da1f1464f6441a9e05e0a2d204388518cf508182668995cff206c",
};

/** The version that the shipped app gives itself in `ur-next` (`earlier-copy.sh`). */
export const EARLIER_VERSION = "1.999";

export const REHEARSALS: Record<string, RunSpec> = {
	"ur-update": { from: "1.313", autoUpdate: "download", fixture: "current" },
	"ur-controls": { from: "1.313", autoUpdate: "download", fixture: "current" },
	"ur-click": { from: "1.313", autoUpdate: "check", fixture: "current" },
	"ur-next": { from: EARLIER_VERSION, autoUpdate: null, fixture: "fresh" },
	"ur-old": {
		from: OLD_RELEASE.version,
		autoUpdate: "download",
		fixture: "fresh",
	},
	"ur-fresh": { from: null, autoUpdate: null, fixture: "fresh" },
};

/** The app finds the update by itself, and downloads nothing before a person asks. */
const untouched: RehearsalStep = {
	name: "rh-outcome-untouched",
	script: outcomeScript("untouched", REFUSED_SECONDS, REFUSED_SECONDS),
	seconds: 300,
	want: {
		staged: "no",
		feed_requests: some,
		archive_requests: "0",
		delta_requests: "0",
	},
};

const REFUSED = { staged: "no", signature_accepted: "0" };
const STAGED = { staged: "yes", signature_accepted: some };

/** What the person of a run does; a run with an entry waits for one. */
const CLICKS: Record<string, string> = {
	"ur-click": `In the guest's window: bring YEN to the front, choose YEN > Check for Updates..., then press "Install and Relaunch". Answer no other dialog; note each one you see.`,
	"ur-next": `In the guest's window: bring YEN to the front, and look at the capsule in the titlebar and at the badge on YEN > Check for Updates... Click the capsule, press "Download" in Settings, and then "Restart to Update". Answer no dialog; note each one you see.`,
};

/** The steps of one run after the app it starts from is installed. */
export function rehearsalSteps(run: string, i: Inputs): RehearsalStep[] {
	const spec = REHEARSALS[run];
	if (!spec) throw new Error(`unknown run ${run}`);
	const newApp = (index: number) => [launch(index)];
	if (!spec.from)
		return [
			{
				name: "rh-devtools",
				script: developerToolsScript(),
				seconds: 60,
				want: { developer_tools: "absent" },
			},
			...beforeSteps,
			...afterwards(i.version, newApp(1), false, "before"),
		];
	const same = (key: string) => (v: string, seen: Seen) =>
		v === at(seen, "rh-installed-old", key);
	const old = installed("old");
	// Nobody notarizes the copy that only calls itself earlier.
	const { gatekeeper: _, ...unnotarized } = old.want;
	const setup: RehearsalStep[] = [
		{
			name: "rh-server",
			script: serverScript(i.tools.sha256, i.tools.feed_bytes),
			seconds: 300,
			want: { trusted: "yes", resolves: some, feed_read: "whole" },
		},
		{
			...old,
			want: {
				...(spec.from === EARLIER_VERSION ? unnotarized : old.want),
				version: spec.from,
			},
		},
		{
			name: "rh-archive",
			script: archiveScript(i.archive.name, i.archive.sha256),
			seconds: 300,
			want: {
				version: i.version,
				build: buildOf(i.version),
				codesign: "verified",
				gatekeeper: "accepted",
				unread: "0",
				entries: some,
				bundle_id: same("bundle_id"),
				team: same("team"),
				public_key: same("public_key"),
			},
		},
		...beforeSteps,
	];
	const live = [
		ready,
		sample("before", { shell_alive: "yes", daemon_alive: "yes" }),
	];
	const session = spec.from !== OLD_RELEASE.version;
	const patched = Object.hasOwn(i.deltas, buildOf(spec.from));
	// A full image after a delta means that the delta did not apply.
	const delivered = (v: string) => v === "full" || (patched && v === "delta");
	const shipped = installed("new", "rh-archive");
	const person = CLICKS[run];
	if (person) {
		return [
			...setup,
			...begin(1, "click", "shipped"),
			...live,
			...(run === "ur-next" ? [untouched] : []),
			...afterwards(
				i.version,
				[
					{
						name: "rh-person",
						script: personScript(i.version),
						seconds: PERSON_SECONDS + 120,
						want: {
							relaunched: "yes",
							app_count: "1",
							app_executable: EXE,
							delivered,
						},
						person,
					},
					shipped,
				],
				true,
			),
		];
	}
	if (run === "ur-controls") {
		const kept = (label: string) => installed(label, "rh-installed-old");
		return [
			...setup,
			...round(
				1,
				"wrongkey",
				"wrongkey",
				{ ...REFUSED, archive_requests: some, signature_refused: some },
				live,
			),
			kept("wrongkey"),
			...round(2, "short", "short", { ...REFUSED, archive_requests: some }),
			kept("short"),
			...round(3, "cut", "cut", { ...REFUSED, archive_requests: some }),
			kept("cut"),
			...round(4, "killed", "full", { ...STAGED, archive_requests: some }, [
				{
					name: "rh-kill",
					script: killInstallerScript(),
					seconds: 60,
					want: { installer_ended: "yes" },
				},
			]),
			kept("killed"),
			// The same rig must still deliver the update, or the refusals prove nothing.
			...round(5, "full", "full", { ...STAGED, archive_requests: some }),
			shipped,
			...afterwards(i.version, newApp(6), true),
		];
	}
	return [
		...setup,
		...round(
			1,
			"shipped",
			"shipped",
			{ ...STAGED, delivered },
			session ? live : [],
		),
		shipped,
		...afterwards(i.version, newApp(2), session),
	];
}

/** The setup shared by every run that is not in the judged list. */
export const homeScripts = (): [string, string][] => [
	["up-home", upHomeScript()],
	["rh-home", rehearsalHomeScript()],
];

export interface RehearsalRecord {
	kind: typeof REHEARSAL_KIND;
	run: string;
	inputs: Inputs;
	cleanup: { deleted?: unknown };
	steps: { name: string; markers: Markers }[];
}

/** The markers of one step that are not what it wants. */
export function stepFindings(step: RehearsalStep, seen: Seen): string[] {
	const got = seen[step.name];
	if (!got) return [`${step.name} did not run`];
	return Object.entries(step.want).flatMap(([key, want]) => {
		const value = got[key];
		const holds =
			value !== undefined &&
			(typeof want === "string" ? value === want : want(value, seen));
		return holds ? [] : [`${step.name} ${key}=${value ?? "none"}`];
	});
}

/** A clone that stays holds its disk and memory on the guest's host. */
export const cloneFindings = (cleanup: { deleted?: unknown }): string[] =>
	cleanup?.deleted === true ? [] : ["the clone was not deleted"];

/** Why a record does not show that the run did what it must, or an empty list. */
export function rehearsalFindings(r: RehearsalRecord): string[] {
	const seen: Seen = Object.fromEntries(
		r.steps.map((s) => [s.name, s.markers]),
	);
	return [
		...rehearsalSteps(r.run, r.inputs).flatMap((s) => stepFindings(s, seen)),
		...cloneFindings(r.cleanup),
	].map((f) => `${r.run}: ${f}`);
}

export interface Player {
	/** Run one script in the clone and give its markers; throws when it fails. */
	run(name: string, script: string, seconds: number): Markers;
	/** Copy the clone's logs out, before the clone is deleted. */
	keep(): void;
	picture(name: string): void;
	say(line: string): void;
}

/**
 * Run the steps in order and return every marker that is not what its step
 * wants. A failed script ends the run, and so does a wrong marker before the
 * first launch, because nothing after a broken setup speaks of the update.
 */
export function play(steps: RehearsalStep[], player: Player): string[] {
	const seen: Seen = {};
	const findings: string[] = [];
	const setup = steps.findIndex((s) => /^(rh-feed|sv-launch)-/.test(s.name));
	const attempt = (what: string, keep: () => void) => {
		try {
			keep();
		} catch (error) {
			const why = error instanceof Error ? error.message : String(error);
			player.say(`LOST|guest-rehearsal|${what}: ${why}`);
		}
	};
	const one = (step: RehearsalStep, index: number) => {
		if (step.person) player.say(`PERSON|guest-rehearsal|${step.person}`);
		const script =
			typeof step.script === "string" ? step.script : step.script(seen);
		seen[step.name] = player.run(step.name, script, step.seconds);
		const bad = stepFindings(step, seen);
		for (const f of bad) player.say(`FINDING|${f}`);
		if (step.picture || bad.length > 0)
			attempt(`picture ${step.name}`, () => player.picture(step.name));
		if (bad.length > 0 && index < setup) throw new Error(bad.join("; "));
		findings.push(...bad);
	};
	try {
		steps.forEach(one);
	} finally {
		attempt("logs", () => player.keep());
	}
	return findings;
}
