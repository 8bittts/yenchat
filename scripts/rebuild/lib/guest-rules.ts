// The reviewed rules that match what a guest run wrote (`_docs/16-rebuild.md`
// → Reference runs in the guest): a preference key of the release domain
// matches its `upgrade-state` row through the inventory key; a path matches a
// location row, a `guest-written-state` (RWS) entry or an exemption.
// Paths are the placeholder paths the run records hold: `$HOME`,
// `$DARWIN_USER` (the per-user folder under /var/folders), `/private/tmp` and
// `/Users/Shared`.

import type { ItemKind, Rule } from "./guest-reconcile";
import { PREFERENCES } from "./upgrade-inventory";
import { prefIdKey } from "./upgrade-state";

const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A path and everything below it. */
const under = (path: string) => new RegExp(`^${esc(path)}(?:/|$)`);
const exact = (path: string) => new RegExp(`^${esc(path)}$`);

const DOMAIN = "user~com.yenchat.yen";

/** One rule per inventory preference key of the release domain; `*` in a key matches any suffix. */
export function prefRules(): Rule[] {
	return Object.keys(PREFERENCES).map((key) => ({
		id: `UPS-pref.${prefIdKey(key)}`,
		kind: "pref" as const,
		pattern: new RegExp(`^${esc(DOMAIN)} ${esc(key).replace(/\\\*/g, ".+")}$`),
	}));
}

/** Location rows a written path or key belongs to. */
export function locationRules(): Rule[] {
	const rule = (id: string, kind: ItemKind, pattern: RegExp): Rule => ({
		id,
		kind,
		pattern,
	});
	const support = "$HOME/Library/Application Support/com.yenchat.yen";
	return [
		rule("UPS-config.app-support", "file", exact(`${support}/config.yen`)),
		rule("UPS-config.app-support", "file", exact(support)),
		rule(
			"UPS-config.runtime-background",
			"file",
			exact(`${support}/.yen-whole-window-background-runtime.yen`),
		),
		rule(
			"UPS-app-support.backgrounds",
			"file",
			under(`${support}/backgrounds`),
		),
		rule(
			"UPS-app-support.update-seen",
			"file",
			exact(`${support}/update-seen-version`),
		),
		rule(
			"UPS-app-support.scratchpad",
			"file",
			exact(`${support}/scratchpad.txt`),
		),
		rule(
			"UPS-app-support.wallpaper-media",
			"file",
			under(`${support}/MovingWallpaper`),
		),
		rule(
			"UPS-state.token-usage-report",
			"file",
			exact("$HOME/.local/state/yen/token-usage.json"),
		),
		rule(
			"UPS-state.claude-limits",
			"file",
			exact("$HOME/.local/state/yen/claude-limits.json"),
		),
		rule(
			"UPS-cache.token-index",
			"file",
			under("$HOME/Library/Caches/com.yenchat.yen/TokenUsage"),
		),
		rule(
			"UPS-temp.clipboard-images",
			"file",
			under("$DARWIN_USER/T/com.yenchat.yen.clipboard-images"),
		),
		rule(
			"UPS-prefs.domain",
			"file",
			exact("$HOME/Library/Preferences/com.yenchat.yen.plist"),
		),
		rule("UPS-prefs.domain", "pref", exact(`${DOMAIN} (domain)`)),
		rule(
			"UPS-prefs.sparkle",
			"pref",
			new RegExp(`^${esc(DOMAIN)} SU[A-Za-z]+$`),
		),
		rule(
			"UPS-prefs.appkit",
			"pref",
			new RegExp(`^${esc(DOMAIN)} NSStatusItem `),
		),
		rule("UPS-cache.sentry", "file", under("$HOME/.cache/yen/sentry")),
		// The row names the folder (0700) and the per-pane sockets in it.
		rule(
			"UPS-session.socket-dir",
			"file",
			/^\$HOME\/\.local\/state\/yen\/zmx(?:\/<uuid>)?$/,
		),
		rule(
			"UPS-session.records",
			"file",
			/^\$HOME\/\.local\/state\/yen\/zmx\/<uuid>\.(?:owner|tty|zmx)$/,
		),
		rule(
			"UPS-session.binaries",
			"file",
			under("$HOME/.local/state/yen/zmx/bin"),
		),
		rule("UPS-session.logs", "file", under("$HOME/.local/state/yen/zmx/logs")),
		rule(
			"UPS-restoration.saved-state",
			"file",
			under("$HOME/Library/Saved Application State/com.yenchat.yen.savedState"),
		),
		// The app cache folder and anything in it that no narrower row names.
		rule(
			"UPS-cache.app",
			"file",
			/^\$HOME\/Library\/Caches\/com\.yenchat\.yen(?:\/(?!TokenUsage(?:\/|$)|sentry(?:\/|$)).*)?$/,
		),
		rule("UPS-state.crash", "file", under("$HOME/.local/state/yen/crash")),
	];
}

export interface RwsEntry {
	id: string;
	kind: ItemKind;
	pattern: RegExp;
	writer: string;
	carry: "must-carry" | "may-rebuild" | "must-not-touch";
	related: string | null;
	notes: string;
}

/** State the reference wrote that no `upgrade-state` row names. */
export const RWS_ENTRIES: RwsEntry[] = [
	{
		id: "RWS-darwin-cache.metal",
		kind: "file",
		pattern: under("$DARWIN_USER/C/com.yenchat.yen"),
		writer:
			"Metal shader cache the system keeps for the app in the per-user cache folder (DARWIN_USER_CACHE_DIR), named by bundle identifier",
		carry: "may-rebuild",
		related: "UPS-cache.app",
		notes:
			"Not the Library/Caches folder UPS-cache.app names; the system rebuilds it on the next launch.",
	},
	{
		id: "RWS-temp.ide-detect-cache",
		kind: "file",
		pattern: /^\$DARWIN_USER\/T\/yen-detect-\d+\.env$/,
		writer:
			"yen-cli/lib/ide/workspace-summary.sh detect_cache_write, run from the shell integration at the first prompt; named by the user's numeric id in $TMPDIR",
		carry: "may-rebuild",
		related: null,
		notes:
			"A cache of the project detection; a missing file is detected again.",
	},
	{
		id: "RWS-temp.ide-detect-result",
		kind: "file",
		pattern:
			/^\$DARWIN_USER\/T\/yen-ide-detect-\d+-\d+\.(?:XXXXXX\.env|(?!X+$)[A-Za-z0-9]{8}|\d{15})$/,
		writer:
			"_yen_ide_start_detect in the zsh and bash shell integration: one result file per detect, removed when the next prompt applies it",
		carry: "may-rebuild",
		related: "RWS-temp.ide-detect-cache",
		notes:
			"The mktemp template of 1.313 ends in .env, so macOS mktemp keeps XXXXXX literally and the name is fixed by shell pid and sequence; a later build ends the template in its run of X, or fills 15 digits when mktemp fails, so the name is random. A pane whose shell outlives the app leaves the file.",
	},
	{
		id: "RWS-home.xdg-folders",
		kind: "file",
		pattern:
			/^\$HOME\/(?:\.cache|\.cache\/yen|\.local|\.local\/state|\.local\/state\/yen)$/,
		writer:
			"the engine's crash reporter ($HOME/.cache/yen) and the session code ($HOME/.local/state/yen) on a home that lacks them, each created with mode 0700 together with any missing parent",
		carry: "must-not-touch",
		related: "UPS-cache.sentry",
		notes:
			"$HOME/.cache, $HOME/.local and $HOME/.local/state are shared XDG folders; an upgrade neither removes nor re-modes them.",
	},
	{
		id: "RWS-home.webkit-shared",
		kind: "file",
		pattern: /^\$HOME\/Library\/WebKit(?:\/Databases)?$/,
		writer:
			"unidentified: a WebKit client in the session created the shared WebKit folder during one run (hunt-fresh-on-nosi); YEN's own WebKit store is $HOME/Library/WebKit/<bundle-id> (UPS-browser.webkit), and Setup Assistant also runs WebKit",
		carry: "must-not-touch",
		related: "UPS-browser.webkit",
		notes:
			"Shared by every WebKit client of the user; an upgrade neither removes nor rewrites it.",
	},
	{
		id: "RWS-home.zsh-history",
		kind: "file",
		pattern: exact("$HOME/.zsh_history"),
		writer: "the login zsh in the pane, when the app ends and the shell exits",
		carry: "must-not-touch",
		related: "UPS-home.shell-startup",
		notes: "The user's shell history; an upgrade writes nothing there.",
	},
];

export function rwsRules(): Rule[] {
	return RWS_ENTRIES.map((e) => ({
		id: e.id,
		kind: e.kind,
		pattern: e.pattern,
	}));
}

export interface Exemption {
	id: string;
	kind: ItemKind;
	pattern: RegExp;
	reason: string;
}

// Apple-named folders and domains written by macOS services; the two
// prompts the launch itself raises have their own exemption below.
const NOT_PROMPT =
	"(?!dt\\.CommandLineTools|accessibility\\.universalAccessAuthWarn|universalaccessAuthWarning)";
const APPLE = "(?:systemgroup\\.)?com\\.apple\\.";
/** Per-user system folders under ~/Library that only macOS services write. */
const SYSTEM_FOLDERS = [
	"Accessibility",
	"Application Support/CloudDocs",
	"Application Support/homeenergyd",
	"Application Support/iCloud",
	"Caches/familycircled",
	"Caches/GameKit",
	"CloudStorage",
	"GameKit",
	"homeenergyd",
	"HTTPStorages/familycircled",
	"Mobile Documents",
	"Application Scripts/<uuid>",
	"Application Support/Animoji",
	"Application Support/networkserviceproxy",
	"DataDeliveryServices",
	"Finance",
	"KeyboardServices",
	"Keychains",
	"Passes",
	"Safari",
	"studentd",
	"Translation",
];
/** Per-user system folders under the /var/folders user directory. */
const DARWIN_SYSTEM = [
	"0",
	"C/gamed",
	"C/studentd",
	"T/.LINKS",
	"T/gamed",
	"T/proactived",
	"T/heard",
	"T/homed",
	"T/studentd",
	"T/Diagnostics",
];
const alternatives = (list: string[]) =>
	list.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");

const SYSTEM_REASON =
	"Written by macOS services under an Apple bundle identifier or a per-user system folder (help, tips, translation, Siri, Screen Time, settings intents, Dock, Spotlight, keychain); YEN names none of them, and the control window before launch shows the same services writing.";
const GLOBAL_REASON =
	"NSGlobalDomain belongs to every app: AppKit's text services (spelling, text replacement, linguistic assets) and appearance write these keys when a text-input app starts; YEN only reads the global domain (UPS-prefs.system-dock-trackpad).";
const PROMPT_REASON =
	"Written by the system prompts the 1.313 launch raises: the accessibility warning (universalAccessAuthWarn) and the developer-tools install dialog (com.apple.dt.CommandLineTools.installondemand). System-owned; the candidate must not raise the install dialog.";

/** System-written state; never part of an upgrade. */
export const EXEMPTIONS: Exemption[] = [
	{
		id: "exempt.system-services",
		kind: "file",
		pattern: new RegExp(
			`^\\$HOME/Library/(?:(?:Caches|HTTPStorages|Containers|Application Scripts|Group Containers|Application Support)/)?(?:group\\.)?${APPLE}${NOT_PROMPT}`,
		),
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.system-services",
		kind: "file",
		pattern: new RegExp(
			`^\\$HOME/Library/Preferences/(?:ByHost(?:/|$)|ContextStoreAgent\\.plist$|familycircled\\.plist$|TokenBucketRateLimiter\\.plist$|group\\.com\\.apple\\.|${APPLE}${NOT_PROMPT})`,
		),
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.system-services",
		kind: "file",
		pattern: new RegExp(
			`^\\$HOME/Library/(?:${alternatives(SYSTEM_FOLDERS)})(?:/|$)`,
		),
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.system-services",
		kind: "file",
		pattern: new RegExp(
			`^\\$DARWIN_USER/(?:(?:${alternatives(DARWIN_SYSTEM)})(?:/|$)|[CT]/${APPLE}${NOT_PROMPT})`,
		),
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.system-services",
		kind: "pref",
		pattern: new RegExp(
			`^(?:user|host)~(?:ContextStoreAgent |familycircled |TokenBucketRateLimiter |group\\.com\\.apple\\.|${APPLE}${NOT_PROMPT})`,
		),
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.system-services",
		kind: "keychain",
		pattern: /^genp\|com\.apple\./,
		reason: SYSTEM_REASON,
	},
	{
		id: "exempt.global-domain",
		kind: "file",
		pattern: /^\$HOME\/Library\/Preferences\/\.GlobalPreferences\.plist$/,
		reason: GLOBAL_REASON,
	},
	{
		id: "exempt.global-domain",
		kind: "pref",
		pattern:
			/^(?:host~NSGlobalDomain |user~NSGlobalDomain (?:NSAutomatic|NSLinguisticDataAssets|NSSpellChecker|NSUserDictionaryReplacementItems$|NSGlassTintAmount$))/,
		reason: GLOBAL_REASON,
	},
	{
		id: "exempt.launch-prompts",
		kind: "file",
		pattern:
			/^(?:\$DARWIN_USER\/C\/com\.apple\.(?:dt\.CommandLineTools\.installondemand|accessibility\.universalAccessAuthWarn)|\/private\/tmp\/\.com\.apple\.dt\.CommandLineTools\.installondemand\.in-progress|\$HOME\/Library\/Preferences\/com\.apple\.universalaccessAuthWarning\.plist)(?:\/|$)/,
		reason: PROMPT_REASON,
	},
	{
		id: "exempt.launch-prompts",
		kind: "pref",
		pattern: /^user~com\.apple\.universalaccessAuthWarning /,
		reason: PROMPT_REASON,
	},
];
