// The repair scripts in a guest clone (`_docs/16-rebuild.md` → Keychain,
// repair scripts and a 1x display in the guest, IAC-cli-repair-scripts). The
// run fills the home with a file at each path that clear-app-cache.sh names and
// a marker beside it, then lists every path before and after each script. Two
// spells in which no script runs show what macOS changes by itself. The
// control runs a copy of the cache script that deletes 2 paths more.
// Never run these scripts on a developer's Mac: the last one ends every YEN.

import { sha256 } from "../../lib/rebuild-data";
import type { Fact, GuestStep, Steps } from "./guest-rows";
import { RUN_DIR } from "./guest-run";

const CUSTOM = "yen-terminal/customizations";
export const DIAGNOSE = `${CUSTOM}/diagnose-yen-cli.sh`;
export const CLEAR = `${CUSTOM}/clear-app-cache.sh`;
/** What the guest gets of the repository: the scripts and the 2 files they load. */
export const REPAIR_SOURCES = [
	DIAGNOSE,
	CLEAR,
	"scripts/lib/yen-cli-resolve.sh",
	"scripts/lib/host-app.sh",
];

const YEN = "com.yenchat.yen";
/** The verify copy, whose id begins with YEN's. */
const VERIFY = "com.yenchat.yenverify";
/** The ids whose data the script must leave. */
const KEPT_IDS = [VERIFY, "com.mitchellh.ghostty"];

const APP_SUPPORT = "Library/Application Support";
const CACHES = "Library/Caches";
const REPORTS = "Library/Logs/DiagnosticReports";
const BACKUPS = `${APP_SUPPORT}/yen-config-backups`;
export const CONFIG = `${APP_SUPPORT}/${YEN}/config.yen`;

const CONFIG_LINES = [
	"theme = YEN",
	"cli: --version",
	"font-size = 14",
	"cli:init zsh",
	"# cli: a comment that stays",
];
const text = (lines: string[]) => `${lines.join("\n")}\n`;
export const CONFIG_SHA = sha256(text(CONFIG_LINES));
export const FIXED_SHA = sha256(
	text(CONFIG_LINES.filter((l) => !l.startsWith("cli:"))),
);

const DATA = `${APP_SUPPORT}/${YEN}`;
/** Each folder or file that the cache script clears, with the planted file in it. */
const CLEARED: [root: string, file?: string][] = [
	[`Library/Saved Application State/${YEN}.savedState`, "windows.plist"],
	// What YEN makes itself in its data folder; the rest of that folder comes back.
	[`${DATA}/MovingWallpaper`, "clip.mp4"],
	[`${DATA}/sound-packs`, "pack/bell.wav"],
	[`${DATA}/sound-packs-install.lock`],
	[`${DATA}/sounds`, "bell.wav"],
	[`${DATA}/update-seen-version`],
	[`${CACHES}/${YEN}`, "Cache.db"],
	[`Library/HTTPStorages/${YEN}`, "httpstorages.sqlite"],
	[`Library/WebKit/${YEN}`, "WebsiteData/state.txt"],
	[`${REPORTS}/yen-2026-12-22-080000.ips`],
	[`${REPORTS}/yen_2026-12-22-080000_guest.diag`],
	// The script keeps the 10 newest backups, and its own is one of them.
	[`${BACKUPS}/20200101-000000`, "config.yen"],
];
const EMPTY = ".config/yen";

/** What stands beside those paths, and what the script says it preserves. */
const MARKERS = [
	...KEPT_IDS.flatMap((id) => [
		`Library/Saved Application State/${id}.savedState/windows.plist`,
		`${APP_SUPPORT}/${id}/config`,
		`${CACHES}/${id}/Cache.db`,
		`Library/HTTPStorages/${id}/httpstorages.sqlite`,
		`Library/WebKit/${id}/WebsiteData/state.txt`,
	]),
	`${APP_SUPPORT}/YEN Notes/note.txt`,
	`${CACHES}/YEN Notes/state.txt`,
	`${REPORTS}/yenverify-2026-12-22-080000.ips`,
	`${REPORTS}/Safari-2026.ips`,
	"Library/Developer/Xcode/DerivedData/YEN-abc/Build/Products/Debug/YEN.app/Contents/keep.txt",
	"Library/Developer/YEN/host-build/1/dd/Build/Products/ReleaseLocal/YEN.app/Contents/keep.txt",
	".config/ghostty/config",
	".config/yen-notes/keep.txt",
	".local/state/yen/crash/planted.yencrash",
	".cache/yen/state.txt",
	".zshrc",
	".bashrc",
	".zsh_history",
	`${DATA}/backgrounds/art.png`,
	`${DATA}/colors.conf`,
	`${DATA}/.hidden-notes`,
	...Array.from(
		{ length: 9 },
		(_, i) => `${BACKUPS}/20200101-00000${i + 1}/config.yen`,
	),
];
/**
 * macOS lets no program delete a folder in `Library/Containers`, only the files
 * in it, and a list shows such a folder by its name. So the run counts the
 * planted files, and names each other file.
 */
const CONTAINER_FILE = "Data/state.txt";
/** macOS's own record of a container, which no program can delete. */
const CONTAINER_RECORD = ".com.apple.containermanagerd.metadata.plist";
const container = (id: string) => `Library/Containers/${id}`;
/** Planted, and named as a marker nowhere: only the comparison of the lists can miss it. */
export const UNNAMED = "Projects/notes.txt";
/** What the control's copy of the script deletes besides. */
export const EXTRA_PATHS = [`${CACHES}/${VERIFY}`, "Projects"];

const pathOf = ([root, file]: [string, string?]) =>
	file ? `${root}/${file}` : root;
const preference = (id: string) => `Library/Preferences/${id}.plist`;
/** The planted paths as a list names them. */
export const PLANTED = {
	cleared: [...CLEARED.map(pathOf), EMPTY, preference(YEN)],
	emptied: [container(YEN)],
	markers: [
		...MARKERS,
		...KEPT_IDS.flatMap((id) => [container(id), preference(id)]),
	],
};
const CLEARED_ROOTS = [
	...CLEARED.map(([root]) => root),
	EMPTY,
	preference(YEN),
];

/** The cache script with 2 more deletes, for the control. */
export function withExtraPaths(script: string): string {
	const before = "\n# Step 5: Clear Application preferences\n";
	if (!script.includes(before))
		throw new Error("the cache script has no step 5 to plant a path in");
	const extra = EXTRA_PATHS.map((p) => `rm -r "$HOME/${p}"`).join("\n");
	return script.replace(before, () => `\n${extra}${before}`);
}

const DIR = `${RUN_DIR}/rows`;
const SOURCE = `${DIR}/yen`;

/** Fill the home; it writes only below `$HOME`, and no preference. */
export function plantScript(): string {
	const files = [
		...CLEARED.map(pathOf),
		...MARKERS,
		...[YEN, ...KEPT_IDS].map((id) => `${container(id)}/${CONTAINER_FILE}`),
		UNNAMED,
	];
	return `set -e
if ls "$HOME/Library/Preferences" 2> /dev/null | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; exit 1; fi
while IFS= read -r f; do
  if [ -e "$HOME/$f" ]; then echo "already_there=$f"; exit 1; fi
  case "$f" in */*) mkdir -p "$HOME/\${f%/*}" ;; esac
  printf 'planted %s\\n' "$f" > "$HOME/$f"
done <<'YEN_PATHS'
${files.join("\n")}
YEN_PATHS
mkdir "$HOME/${EMPTY}"
cat > "$HOME/${CONFIG}" <<'YEN_CONFIG'
${CONFIG_LINES.join("\n")}
YEN_CONFIG
echo "yen_before=absent"
echo "marker=rr-plant"
`;
}

const ALL_IDS = [YEN, ...KEPT_IDS].join(" ");
/** The preferences go through macOS, which holds them in memory. */
const PREFERENCES = `set -e
for id in ${ALL_IDS}; do
  defaults write "$id" SUEnableAutomaticChecks -bool false
  defaults write "$id" planted -string "$id"
done
sleep 5
for id in ${ALL_IDS}; do test -f "$HOME/Library/Preferences/$id.plist"; done
echo "marker=rr-preferences"
`;

function sourcesStep(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad sources digest");
	return `set -e
mkdir -p "${SOURCE}"
test "$(shasum -a 256 "${RUN_DIR}/sources.tgz" | cut -d' ' -f1)" = "${sha}"
tar -xzf "${RUN_DIR}/sources.tgz" -C "${SOURCE}"
echo "marker=rr-sources"
`;
}

/** Folders that macOS can guard with a prompt: no list looks in them, and no script names one. */
export const GUARDED = [
	".Trash",
	"Desktop",
	"Documents",
	"Downloads",
	"Movies",
	"Music",
	"Pictures",
	"Library/Accounts",
	`${APP_SUPPORT}/AddressBook`,
	`${APP_SUPPORT}/CallHistoryDB`,
	`${APP_SUPPORT}/com.apple.TCC`,
	"Library/Calendars",
	"Library/CloudStorage",
	"Library/Group Containers",
	"Library/HomeKit",
	"Library/IdentityServices",
	"Library/Mail",
	"Library/Messages",
	"Library/Mobile Documents",
	"Library/Photos",
	"Library/Reminders",
	"Library/Safari",
	"Library/Suggestions",
];

/** The names of the lists, in the order that the run takes them. */
export const LISTS = [
	"start",
	"rested",
	"diagnosed",
	"fixed",
	"cleared",
	"end",
] as const;
export type List = (typeof LISTS)[number];
export const listFile = (list: List) => `list-${list}.txt`;

const SKIP = GUARDED.map((p) => `$HOME/${p}`).join(":");
const OUTSIDE = "APPS=/Applications LOGS=/Library/Logs/DiagnosticReports";

/** List every path of the home, the applications and the system's crash reports. */
export function listScript(
	list: List,
	dir = RUN_DIR,
	outside = OUTSIDE,
): string {
	return `set -e
perl "${dir}/snap.pl" "${dir}/${listFile(list)}" "${SKIP}" HOME="$HOME" ${outside}
echo "entries=$(grep -c '^[DFLSPO]' "${dir}/${listFile(list)}")"
echo "marker=rr-list-${list}"
`;
}

/**
 * Wait until no path came or went in 3 turns. After a first login macOS fills
 * its own folders for minutes, and a list taken then blames a script for them.
 */
export function quietScript(
	dir = RUN_DIR,
	outside = OUTSIDE,
	nap = "sleep 30",
): string {
	return `names() {
  perl "${dir}/snap.pl" "${dir}/quiet.txt" "${SKIP}" HOME="$HOME" ${outside}
  cut -f1,5,6 "${dir}/quiet.txt" | shasum -a 256
}
turn=0
still=0
last=$(names)
while [ "$turn" -lt 24 ] && [ "$still" -lt 3 ]; do
  turn=$((turn + 1))
  ${nap}
  now=$(names)
  if [ "$now" = "$last" ]; then still=$((still + 1)); else still=0; fi
  last=$now
done
if [ "$still" -ge 3 ]; then echo "quiet_after=$turn"; else echo "quiet_after=never"; fi
`;
}

/** What macOS writes by itself while no script runs. */
const rest = (name: string): GuestStep => ({
	name,
	script: `${quietScript()}echo "marker=${name}"
`,
	seconds: 1500,
});

const CLI = "/Applications/YEN.app/Contents/Resources/bin/yen";
const PROMPTS =
	"SecurityAgent|UserNotificationCenter|universalAccessAuthWarn|CoreServicesUIAgent";

/** Run one script as a person does, with no YEN on the PATH, and keep what it says. */
const runStep = (
	name: string,
	path: string,
	more: string,
	args = "",
): GuestStep => ({
	name,
	script: `set -e
export PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/zsh
unset TERM_PROGRAM YEN_RESOURCES_DIR YEN_BIN_DIR
out="${DIR}/${name}.txt"
code=0
/bin/bash "${SOURCE}/${path}" ${args} > "$out" 2>&1 < /dev/null || code=$?
echo "exit=$code"
${more}
sleep 5
if pgrep -x yen > /dev/null; then echo "app_running=yes"; else echo "app_running=no"; fi
osascript -l JavaScript "${RUN_DIR}/windows.js" > "${DIR}/${name}-windows.txt"
echo "prompts=$(grep -cE '"owner":"(${PROMPTS})"' "${DIR}/${name}-windows.txt" || true)"
echo "marker=${name}"
`,
	seconds: 600,
});

export function repairSteps(sha: string): GuestStep[] {
	const list = (name: List): GuestStep => ({
		name: `rr-list-${name}`,
		script: listScript(name),
		seconds: 600,
		pull: listFile(name),
	});
	const names = `echo "names_cli=$(grep -cF 'CLI script found: ${CLI}' "$out" || true)"`;
	const files = (ids: string[]) =>
		`$(cd "$HOME/Library/Containers" && find ${ids.join(" ")} -type f -path '*/${CONTAINER_FILE}' | wc -l | tr -d ' ')`;
	const count = `echo "container_files=${files([YEN])}"
echo "container_markers=${files(KEPT_IDS)}"
echo "container_others=$(cd "$HOME/Library/Containers" && find ${YEN} -type f ! -path '*/${CONTAINER_FILE}' | sed 's|.*/||' | sort -u | paste -sd, -)"
echo "steps=$(grep -c '^\\[[0-9]*/12\\]' "$out" || true)"`;
	return [
		{ name: "rr-sources", script: sourcesStep(sha), seconds: 60 },
		{ name: "rr-plant", script: plantScript(), seconds: 60 },
		{ name: "rr-preferences", script: PREFERENCES, seconds: 60 },
		list("start"),
		rest("rr-rest"),
		list("rested"),
		runStep("rr-diagnose", DIAGNOSE, names),
		list("diagnosed"),
		runStep("rr-fix", DIAGNOSE, names, "--fix"),
		list("fixed"),
		runStep("rr-clear", CLEAR, count),
		list("cleared"),
		rest("rr-rest-again"),
		list("end"),
	];
}

// ---- the lists and their judgment ----

/** Path → kind, mode, size and digest, as one text. */
export type Listing = Map<string, string>;

/** Read a list; a cut one, or one without a home, throws. */
export function parseListing(raw: string): Listing {
	const lines = raw.trimEnd().split("\n");
	if (lines.at(-1) !== "END") throw new Error("the list is cut");
	if (!lines.includes("R\tHOME\tpresent"))
		throw new Error("the list has no home");
	const out: Listing = new Map();
	for (const line of lines) {
		const [kind = "", mode, size, sha, label, rel] = line.split("\t");
		if (!/^[DFLSPOE]$/.test(kind) || !rel) continue;
		out.set(
			label === "HOME" ? rel : `${label}/${rel}`,
			`${kind} ${mode} ${size} ${sha}`,
		);
	}
	return out;
}

export interface Change {
	removed: string[];
	added: string[];
	changed: string[];
}

export function changeOf(before: Listing, after: Listing): Change {
	const keys = (l: Listing) => [...l.keys()].sort();
	return {
		removed: keys(before).filter((p) => !after.has(p)),
		added: keys(after).filter((p) => !before.has(p)),
		changed: keys(before).filter(
			(p) => after.has(p) && after.get(p) !== before.get(p),
		),
	};
}

const all = (c: Change) => [...c.removed, ...c.added, ...c.changed];
const under = (path: string, root: string) =>
	path === root || path.startsWith(`${root}/`);
const digestIn = (l: Listing, path: string) =>
	l.get(path)?.split(" ")[3] ?? "none";

/**
 * The folder that a path belongs to: `Library/Caches/com.example`, or the first
 * name elsewhere. macOS's own preference files count as one folder, because its
 * services write them one by one in the minutes after a login.
 */
export function tree(path: string): string {
	if (/^Library\/Preferences\/com\.apple\.[^/]+$/.test(path))
		return "Library/Preferences/com.apple.*";
	const parts = path.split("/");
	return parts.slice(0, parts[0] === "Library" ? 3 : 1).join("/");
}

export interface RepairFacts {
	/** How many paths the first list holds, and the planted ones that it lacks. */
	listed: number;
	not_planted: string[];
	/** The folders in which a path changed, and in which one went, while no script ran. */
	by_macos: { changed: string[]; removed: string[] };
	diagnose: Change;
	fix: Change;
	clear: Change;
	/** The digest of config.yen at the start and after the fix and cache scripts. */
	config: Record<"start" | "fixed" | "cleared", string>;
	/** The digest of the copy that each script made. */
	copies: Record<"fix" | "clear", string>;
}

const planted = [
	...PLANTED.cleared,
	...PLANTED.emptied,
	...PLANTED.markers,
	CONFIG,
	UNNAMED,
];
const FIX_COPY = new RegExp(`^${CONFIG}\\.backup\\.\\d{8}-\\d{6}$`);
const CLEAR_COPY = new RegExp(`^${BACKUPS}/\\d{8}-\\d{6}/config\\.yen$`);
const CLEAR_ADDS = new RegExp(
	`^${BACKUPS}/\\d{8}-\\d{6}(?:/(?:config\\.yen(?:\\.backup\\.\\d{8}-\\d{6})?|colors\\.conf|\\.hidden-notes|backgrounds(?:/art\\.png)?))?$`,
);

const trees = (paths: string[]) => [...new Set(paths.map(tree))].sort();

/** What the lists show, small enough for the record. */
export function repairFacts(lists: Record<List, Listing>): RepairFacts {
	const fix = changeOf(lists.diagnosed, lists.fixed);
	const clear = changeOf(lists.fixed, lists.cleared);
	const quiet = [
		changeOf(lists.start, lists.rested),
		changeOf(lists.cleared, lists.end),
	];
	const copy = (list: Listing, change: Change, name: RegExp) =>
		change.added
			.filter((p) => name.test(p))
			.map((p) => digestIn(list, p))
			.join(",") || "none";
	return {
		listed: lists.start.size,
		not_planted: planted.filter((p) => !lists.start.has(p)),
		by_macos: {
			changed: trees(quiet.flatMap(all)),
			removed: trees(quiet.flatMap((c) => c.removed)),
		},
		diagnose: changeOf(lists.rested, lists.diagnosed),
		fix,
		clear,
		config: {
			start: digestIn(lists.start, CONFIG),
			fixed: digestIn(lists.fixed, CONFIG),
			cleared: digestIn(lists.cleared, CONFIG),
		},
		copies: {
			fix: copy(lists.fixed, fix, FIX_COPY),
			clear: copy(lists.cleared, clear, CLEAR_COPY),
		},
	};
}

/** A database that a macOS service holds open: its text changes at any moment, and none of the 3 scripts writes one. */
const SERVICE_DATABASE =
	/^Library\/[^/]+\/com\.apple\.[^/]+\/(?:.+\/)?[^/]+\.(?:db|sqlite)(?:-wal|-shm)?$/;

/**
 * The paths of a change that no rule allows. macOS may change its own folders,
 * but only those it also changed while no script ran, and none that holds a
 * planted path. A path that is gone needs a folder where macOS removed one.
 * Only a write to a service's own database needs no such sign.
 */
function unexplained(
	change: Change,
	f: RepairFacts,
	allow: (path: string, how: keyof Change) => boolean,
): string[] {
	const own = (path: string, how: keyof Change) => {
		if (how === "changed" && SERVICE_DATABASE.test(path)) return true;
		const folder = tree(path);
		const by = how === "removed" ? f.by_macos.removed : f.by_macos.changed;
		return by.includes(folder) && !planted.some((p) => under(p, folder));
	};
	return (["removed", "added", "changed"] as const).flatMap((how) =>
		change[how]
			.filter((p) => !allow(p, how) && !own(p, how))
			.map((p) => `${how} ${p}`),
	);
}

const names = (paths: string[]) => {
	if (paths.length === 0) return "none";
	const more = paths.length > 6 ? ` and ${paths.length - 6} more` : "";
	return `${paths.slice(0, 6).join(", ")}${more}`;
};

export function judgeRepair(steps: Steps, f: RepairFacts): Fact[] {
	const ran = (name: string) => {
		const kv = steps[name] ?? {};
		return {
			kv,
			ok: kv.exit === "0" && kv.prompts === "0" && kv.app_running === "no",
			text: `exit ${kv.exit ?? "none"}, prompts ${kv.prompts ?? "unread"}, YEN running ${kv.app_running ?? "unread"}`,
		};
	};
	const diagnose = ran("rr-diagnose");
	const fix = ran("rr-fix");
	const clear = ran("rr-clear");
	const diagnosed = unexplained(f.diagnose, f, () => false);
	const fixed = unexplained(
		f.fix,
		f,
		(p, how) =>
			(how === "changed" && p === CONFIG) ||
			(how === "added" && FIX_COPY.test(p)),
	);
	const cleared = unexplained(f.clear, f, (p, how) =>
		how === "removed"
			? p !== CONFIG && CLEARED_ROOTS.some((root) => under(p, root))
			: how === "added" && CLEAR_ADDS.test(p),
	);
	const removed = new Set(f.clear.removed);
	const left = PLANTED.cleared.filter((p) => !removed.has(p));
	const touched = new Set([f.diagnose, f.fix, f.clear].flatMap(all));
	const lost = PLANTED.markers.filter((p) => touched.has(p));
	const same = (sha: string) => (sha === FIXED_SHA ? "same" : "other");
	const quiet = ["rr-rest", "rr-rest-again"].map(
		(name) => steps[name]?.quiet_after ?? "none",
	);
	return [
		{
			fact: "guest-was-quiet-before-each-count",
			holds: quiet.every((turns) => /^\d+$/.test(turns)),
			observed: quiet.join(", "),
		},
		{
			fact: "home-filled",
			holds:
				f.not_planted.length === 0 &&
				f.listed > planted.length &&
				f.config.start === CONFIG_SHA,
			observed: `${f.listed} paths, ${planted.length} of them planted, missing ${names(f.not_planted)}`,
		},
		{
			fact: "diagnose-names-the-cli",
			holds: diagnose.ok && diagnose.kv.names_cli === "1",
			observed: `${diagnose.text}, named ${diagnose.kv.names_cli ?? "none"}`,
		},
		{
			fact: "diagnose-changes-nothing",
			holds: diagnosed.length === 0,
			observed: names(diagnosed),
		},
		{
			fact: "fix-removes-only-the-invalid-lines",
			holds:
				fix.ok &&
				f.config.fixed === FIXED_SHA &&
				f.copies.fix === CONFIG_SHA &&
				fixed.length === 0,
			observed: `${fix.text}, config ${same(f.config.fixed)}, other changes ${names(fixed)}`,
		},
		{
			fact: "cache-script-clears-each-path",
			holds:
				clear.ok &&
				clear.kv.steps === "12" &&
				clear.kv.container_files === "0" &&
				["", CONTAINER_RECORD].includes(
					clear.kv.container_others ?? "unread",
				) &&
				left.length === 0,
			observed: `${clear.text}, ${clear.kv.steps ?? "no"} steps, ${clear.kv.container_files ?? "unread"} planted files in containers beside ${clear.kv.container_others || "nothing"}, left ${names(left)}`,
		},
		{
			fact: "config-restored",
			holds: f.config.cleared === FIXED_SHA && f.copies.clear === FIXED_SHA,
			observed: `config ${same(f.config.cleared)}, copy ${same(f.copies.clear)}`,
		},
		{
			fact: "markers-kept",
			holds:
				lost.length === 0 &&
				clear.kv.container_markers === String(KEPT_IDS.length),
			observed: `${PLANTED.markers.length} markers, touched ${names(lost)}`,
		},
		{
			fact: "only-intended-paths-change",
			holds: cleared.length === 0,
			observed: `${all(f.clear).length} changes, not intended ${names(cleared)}`,
		},
	];
}

/** The facts that the control's 2 extra deletes must break. */
export const REPAIR_CONTROL = ["markers-kept", "only-intended-paths-change"];
