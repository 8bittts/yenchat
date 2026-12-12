// Formats below the upgrade floor (`_docs/16-rebuild.md` → Upgrade from
// 1.313): one `upgrade-below-floor` row (UPF) per migration, compatibility
// reader or legacy path in the 1.313 sources. Nothing here is removed; each row
// says whether the code acts only on state older than 1.313 (`below-floor`) or
// still acts on state a 1.313 install can hold (`reaches-floor`), so the
// rebuild knows which it may leave out. `below-floor` needs both halves: no
// release from v1.271 to 1.313 writes the state, and 1.313 rewrites or removes
// an older copy when the owning code runs. A reader of a form that 1.313
// leaves in place reaches the floor.
//
// The rows are authored. The generator fails when a cited file no longer holds
// its anchor at `app.commit` (tracked files) or in the digest-checked mirror,
// or when a row cites a UPS row that does not exist.
//
// Usage: bun scripts/rebuild/61-below-floor.ts [--check]

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	type Finding,
	type Row,
	sha256,
} from "../lib/rebuild-data";
import { appCommit, readRows, STATE_ROWS } from "./60-persisted-state";
import { writeChecked } from "./lib/checked-write";
import { REPO_ROOT } from "./lib/host";
import { referenceReplayRoot } from "./lib/reference-replay";
import {
	gitCommitTracked,
	MIRROR_DIR,
	mirrorCorpus,
	readSourceRows,
} from "./lib/upgrade-corpus";

export const FLOOR_ROWS = "rebuild/rows/upgrade-below-floor.jsonl";
export const FLOOR_RECORD = "rebuild/upgrade/below-floor.json";

const O = "yen-terminal/overlays/macos/Sources/";
const M = "yen-terminal/ghostty/macos/Sources/";
const Z = "yen-terminal/ghostty/src/";
const CMDS = "_docs/12-commands.md";
const DESK = "_docs/13-desktop-features.md";
const ARCH = "_docs/01-architecture.md";
const SEC = "_docs/04-security.md";

export interface FloorEntry {
	key: string;
	/** File → a string that file must hold. */
	anchors: Record<string, string>;
	handles: string;
	reach: "below-floor" | "reaches-floor";
	proof: string;
	cites: string[];
	owner: string;
	evidence: "source-inspected" | "unverified";
	notes: string;
}

export const FLOOR: FloorEntry[] = [
	{
		key: "config.legacy-name",
		anchors: {
			[`${Z}config/file_load.zig`]: "pub fn legacyDefaultXdgPath",
		},
		handles:
			"a config file named `config` without the .yen extension, in the XDG folder or Application Support",
		reach: "reaches-floor",
		proof:
			"The engine comment dates the name to before 1.3.0, but 1.313 still loads the file when config.yen is missing, and no 1.313 code renames it.",
		cites: ["UPS-config.legacy"],
		owner: CMDS,
		evidence: "source-inspected",
		notes:
			"A 1.313 user configured only through a legacy-named file loses the configuration if the rebuild drops the fallback.",
	},
	{
		key: "config.renamed-keys",
		anchors: { [`${Z}config/Config.zig`]: "pub const compatibility" },
		handles:
			"engine config keys renamed or removed upstream (background-blur-radius, scrollback-limit, bold-is-bright, cursor-invert-fg-bg and the rest of the map)",
		reach: "reaches-floor",
		proof:
			"Config files are user text that no release rewrites, so a 1.313 config can hold any key the map renames.",
		cites: ["UPS-config.app-support", "UPS-config.xdg", "UPS-config.includes"],
		owner: CMDS,
		evidence: "source-inspected",
		notes: "Inherited from the engine; libghostty keeps the parser.",
	},
	{
		key: "config.split-opacity-drop",
		anchors: {
			[`${O}Features/Settings/ManagedConfigDocument.swift`]:
				'if key == "unfocused-split-opacity" { continue }',
		},
		handles:
			"an `unfocused-split-opacity` line a removed Settings control once wrote",
		reach: "reaches-floor",
		proof:
			"Every Settings write drops the line, including one the user wrote by hand, and the engine still accepts the key.",
		cites: ["UPS-config.app-support"],
		owner: DESK,
		evidence: "source-inspected",
		notes:
			"Reported as a disagreement: a valid hand-set engine key is deleted by an unrelated Settings change.",
	},
	{
		key: "config.prefixed-unbinds",
		anchors: {
			[`${O}Features/Settings/KeybindConfigMerger.swift`]:
				"made legacy prefixed unbinds unreclaimable",
		},
		handles: "`keybind = global:...=unbind` lines older Settings builds wrote",
		reach: "reaches-floor",
		proof:
			"The lines stay in the user's config until Settings rewrites the binding, so a 1.313 config can still hold them.",
		cites: ["UPS-config.app-support"],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
	{
		key: "pref.global-volume",
		anchors: {
			[`${O}Helpers/NotificationSoundManager.swift`]:
				"private func migrateGlobalVolume()",
		},
		handles: "the retired global `YENNotificationVolume` key",
		reach: "below-floor",
		proof:
			"At v1.271, the oldest public tag, only this migration names the key; no release from v1.271 to 1.313 writes it, and the migration deletes it when the sound manager first loads (the first bell, notification or Settings window of a run).",
		cites: ["UPS-pref.YENNotificationVolume"],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
	{
		key: "pref.expanded-services",
		anchors: {
			[`${O}Helpers/NotificationSoundManager.swift`]:
				"private func migrateExpandedServiceDefaults()",
		},
		handles:
			"notification preferences saved before the Build stream existed, seeded from General",
		reach: "reaches-floor",
		proof:
			"It runs each time the sound manager first loads in a run (the first bell, notification or Settings window) and copies the General sound, volume and delivery into each Build key that is unset, so 1.313 state with Build unset changes then.",
		cites: [
			"UPS-pref.YENNotificationDelivery.any",
			"UPS-pref.YENNotificationSound.any",
			"UPS-pref.YENNotificationVolume.any",
		],
		owner: DESK,
		evidence: "source-inspected",
		notes:
			"The rebuild must reproduce the copy or prove Build is always set before it reads one.",
	},
	{
		key: "pref.sound-bare-names",
		anchors: {
			[`${O}Helpers/NotificationSoundManager.swift`]:
				"private func migrateLegacySelectionIdentifiersIfNeeded()",
		},
		handles:
			"a sound selection stored as a bare system sound name instead of `system:<name>`",
		reach: "below-floor",
		proof:
			"v1.271 already stores every selection with a prefix, and 1.313 stores only prefixed IDs, which the migration leaves unchanged. It rewrites a stored bare name when the sound manager first loads.",
		cites: ["UPS-pref.YENNotificationSound.any"],
		owner: DESK,
		evidence: "source-inspected",
		notes:
			"It also turns an unparsable value into `none`; 1.313 never writes one.",
	},
	{
		key: "pref.retired-custom-sounds",
		anchors: {
			[`${O}Helpers/NotificationSoundManager.swift`]:
				"private func migrateRetiredCustomSoundSelectionsIfNeeded()",
		},
		handles:
			"sound selections with the retired `custom:` and `bundled:` prefixes",
		reach: "below-floor",
		proof:
			"The migration is present at v1.271; in 1.313 only a DEBUG test helper builds a `bundled:` ID. It replaces a stored retired ID when the sound manager first loads.",
		cites: ["UPS-pref.YENNotificationSound.any"],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
	{
		key: "pref.custom-icon-v1",
		anchors: {
			[`${M}Features/Custom App Icon/Extensions/UserDefaults+AppIcon.swift`]:
				'customIconKeyOld = "CustomYENIcon"',
		},
		handles:
			"the icon name stored under `CustomYENIcon` before the Dock tile plugin format",
		reach: "reaches-floor",
		proof:
			"1.313's AppDelegate still writes `CustomYENIcon` as a cache, and every read of `appIcon` removes it.",
		cites: ["UPS-pref.CustomYENIcon", "UPS-pref.CustomYENIcon2"],
		owner: DESK,
		evidence: "source-inspected",
		notes:
			"Reported as a disagreement: two 1.313 paths write and remove the same key.",
	},
	{
		key: "restoration.terminal-versions",
		anchors: {
			[`${O}Features/Terminal/TerminalRestorable.swift`]:
				"codedVersion > 0 && codedVersion <= Self.version",
			[`${M}Features/Terminal/TerminalRestorableState+InteralState.swift`]:
				"// MARK: - Version 5 (1.2.3)",
		},
		handles: "saved window state coded with versions 1 to 8",
		reach: "below-floor",
		proof:
			"Every release from v1.271 to 1.313 encodes terminal state version 9, and a run that restores or opens a window saves it again in that version.",
		cites: ["UPS-restoration.saved-state"],
		owner: ARCH,
		evidence: "source-inspected",
		notes:
			"Fields added later at version 9 decode as optional; those reach the floor and belong to UPS-restoration.saved-state.",
	},
	{
		key: "icon.colorized-v0",
		anchors: {
			[`${O}Features/Custom App Icon/ColorizedYENIcon.swift`]:
				"// If no version exists then this is the legacy v0 format.",
		},
		handles: "a colorized icon encoded without a `version` field",
		reach: "reaches-floor",
		proof:
			"v1.271 already encodes version 1, but nothing in 1.313 calls the writer of `CustomYENIcon2` (AppIconUpdater.update), so a record an older build stored stays as written and the Dock tile plugin still decodes it.",
		cites: ["UPS-pref.CustomYENIcon2"],
		owner: DESK,
		evidence: "unverified",
		notes:
			"Whether any build stored a record without a version is not provable from the public history.",
	},
	{
		key: "wallpaper.schema-1-2",
		anchors: {
			[`${O}Features/MovingWallpaper/WallpaperPersistenceStore.swift`]:
				"private func runMigrationsIfNeeded()",
		},
		handles:
			"wallpaper records of schema 1 (no displayUUID or bookmark) and 2 (no spaceIndex)",
		reach: "reaches-floor",
		proof:
			"The store first shipped in v1.283 with schema 2, and v1.285 onward writes schema 3. Both migration steps only stamp the version: a record keeps its old shape until the next save, so a 1.313 install can hold a v1.283 record without spaceIndex, and `load` still has to accept it.",
		cites: [
			"UPS-pref.com.yenchat.yen.movingWallpaper.desktopFiles",
			"UPS-pref.com.yenchat.yen.movingWallpaper.persistenceSchemaVersion",
		],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
	{
		key: "intents.action-key-fallback",
		anchors: {
			[`${O}Features/App Intents/IntentPermission.swift`]:
				"guard allowLegacyActionKeyFallback else { return nil }",
		},
		handles:
			"a Shortcuts command entity saved with an action key instead of the action identity",
		reach: "reaches-floor",
		proof:
			"Shortcuts keep the stored identity in the user's Shortcuts library, which no YEN release rewrites.",
		cites: ["UPS-system.grants"],
		owner: SEC,
		evidence: "unverified",
		notes:
			"Which releases saved action keys is not provable from the public history; the Phase 2 capture should list a saved shortcut's entity identifier.",
	},
	{
		key: "settings.border-width-nearest",
		anchors: {
			[`${O}Features/Settings/SettingsStudioPanes.swift`]:
				"static func nearest(to width: Double) -> SettingsBorderWeight",
		},
		handles: "a window border width that is not one of the current segments",
		reach: "reaches-floor",
		proof:
			"The width stays as stored until the user picks a segment, so a 1.313 preference can hold any older width.",
		cites: ["UPS-pref.com.yenchat.yen.windowBorder.width"],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
	{
		key: "notification.legacy-userinfo",
		anchors: {
			[`${O}App/AppDelegate+NotificationSound.swift`]:
				'static let legacySurfaceIDUserInfoKey = "surface"',
		},
		handles:
			"notification userInfo keys `surface` and `requireFocus` from before the route metadata",
		reach: "reaches-floor",
		proof: "1.313 still writes both keys on every notification it posts.",
		cites: ["UPS-system.delivered-notifications"],
		owner: DESK,
		evidence: "source-inspected",
		notes: "",
	},
];

function anchorFindings(
	entry: FloorEntry,
	readTracked: (path: string) => string | null,
	mirror: Map<string, string> | null,
): Finding[] {
	const findings: Finding[] = [];
	for (const [file, anchor] of Object.entries(entry.anchors)) {
		const isMirror = file.startsWith(`${MIRROR_DIR}/`);
		if (isMirror && mirror === null) continue;
		const text = isMirror ? (mirror?.get(file) ?? null) : readTracked(file);
		if (text === null) {
			findings.push({ where: `UPF-${entry.key}`, problem: `missing ${file}` });
		} else if (!text.includes(anchor)) {
			findings.push({
				where: `UPF-${entry.key}`,
				problem: `${file} no longer holds its anchor`,
			});
		}
	}
	return findings;
}

export function floorRows(): Row[] {
	return FLOOR.map((entry) => ({
		anchors: entry.anchors,
		cites: [...entry.cites].sort(),
		evidence: entry.evidence,
		handles: entry.handles,
		id: `UPF-${entry.key}`,
		notes: entry.notes,
		owner: entry.owner,
		proof: entry.proof,
		reach: entry.reach,
		sources: Object.keys(entry.anchors).sort(),
	}));
}

/**
 * Anchor and citation findings. `mirror` is null when the mirror is absent;
 * its anchors are then skipped, and the caller decides whether that is allowed.
 */
export function floorFindings(
	readTracked: (path: string) => string | null,
	mirror: Map<string, string> | null,
	stateRows: Row[],
): Finding[] {
	const ups = new Set(stateRows.map((row) => String(row.id)));
	const findings: Finding[] = [];
	for (const entry of FLOOR) {
		findings.push(...anchorFindings(entry, readTracked, mirror));
		for (const id of entry.cites) {
			if (!ups.has(id)) {
				findings.push({ where: `UPF-${entry.key}`, problem: `unknown ${id}` });
			}
		}
	}
	return findings;
}

export function floorOutput(commit: string): {
	rowsText: string;
	recordText: string;
} {
	const rows = floorRows();
	const rowsText = canonicalJsonl(rows);
	const count = (reach: string) => rows.filter((r) => r.reach === reach).length;
	const record = {
		app_commit: commit,
		counts: {
			"below-floor": count("below-floor"),
			"reaches-floor": count("reaches-floor"),
			rows: rows.length,
		},
		set_digest: sha256(rowsText),
	};
	return { rowsText, recordText: canonicalJson(record) };
}

/** A reader of tracked files at a commit that returns null for a missing file. */
export function trackedAt(
	repoRoot: string,
	commit: string,
): (path: string) => string | null {
	const reader = gitCommitTracked(repoRoot, commit);
	const files = new Set(reader.list());
	return (path) => (files.has(path) ? reader.read(path) : null);
}

function main(): void {
	const check = process.argv.includes("--check");
	const commit = appCommit(REPO_ROOT);
	// The reference's mirror text is the replay at app.commit, never the live tree.
	const corpus = mirrorCorpus(
		referenceReplayRoot(REPO_ROOT),
		readSourceRows(REPO_ROOT),
	);
	if (corpus.drifted.length > 0)
		throw new Error("the reference replay differs from the source inventory");
	const mirror = new Map(corpus.texts.map((t) => [t.path, t.text]));
	const findings = floorFindings(
		trackedAt(REPO_ROOT, commit),
		mirror,
		readRows(REPO_ROOT, STATE_ROWS),
	);
	for (const finding of findings) {
		console.error(`FINDING ${finding.where}: ${finding.problem}`);
	}
	if (findings.length > 0) {
		console.error(`FAIL|below-floor|findings=${findings.length}`);
		process.exit(1);
	}
	const output = floorOutput(commit);
	let stale = 0;
	for (const [path, text] of [
		[FLOOR_ROWS, output.rowsText],
		[FLOOR_RECORD, output.recordText],
	] as const) {
		const full = join(REPO_ROOT, path);
		if (existsSync(full) && readFileSync(full, "utf8") === text) continue;
		stale += 1;
		if (check) console.error(`STALE ${path}`);
		else writeChecked(path, text);
	}
	if (check && stale > 0) {
		console.error(`FAIL|below-floor|rows=${FLOOR.length} stale=${stale}`);
		process.exit(1);
	}
	console.log(
		`RAN|below-floor|rows=${FLOOR.length} findings=0 ${check ? "stale=0" : `written=${stale}`}`,
	);
}

if (import.meta.main) main();
