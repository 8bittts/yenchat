// Which config file the installed app reads (`_docs/16-rebuild.md` → Config
// files in the guest): one launch of the candidate per case in one clone, with
// the release's own bundle identifier and the guest user's own home. The pane's
// `.zshrc` asks the engine for the size of a cell (`CSI 16 t`), which follows
// the font size, so a reading shows the size the terminal uses and not what a
// command prints. Nothing is clicked or typed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson, sha256 } from "../../lib/rebuild-data";
import { APP_PATH, RUN_DIR } from "./guest-run";
import type { ScfRow } from "./guest-sessions-ess";
import { type Pins, readPins } from "./guest-survival-check";

export const PATH_RUN = "cp-candidate";
export const PATH_KIND = "guest-config-path";
export const PATH_RECORD = "rebuild/guest/config/config-path.json";
const DIR = `${RUN_DIR}/config-path`;
const APP_EXE = `${APP_PATH}/Contents/MacOS/yen`;

const SUPPORT = "Library/Application Support/com.yenchat.yen/config.yen";
const XDG = ".config/yen/config";
const GHOSTTY = [
	".config/ghostty/config",
	"Library/Application Support/com.mitchellh.ghostty/config",
];

/** The font size that each case writes into each file, by its path in the home. */
export const PATH_CASES: Record<string, Record<string, number>> = {
	none: {},
	"support-14": { [SUPPORT]: 14 },
	"support-30": { [SUPPORT]: 30 },
	ghostty: Object.fromEntries(GHOSTTY.map((path) => [path, 30])),
	both: { ...Object.fromEntries(GHOSTTY.map((p) => [p, 30])), [XDG]: 14 },
};
const CASE_NAMES = Object.keys(PATH_CASES);

/** Every config file that a case may write; each launch starts with none of them. */
const ALL_FILES = [SUPPORT, XDG, ...GHOSTTY];

/** The pane's shell asks the engine once and writes down `<height>x<width>` of a cell, in pixels. */
export const PATH_ZSHRC = `PS1='$ '
if [[ ! -e "${DIR}/cell" ]]; then
  printf '\\e[16t'
  IFS= read -r -s -t 10 -d t reply
  reply=\${reply##*\\[6;}
  print -r -- "\${reply/;/x}" > "${DIR}/cell.new" && mv "${DIR}/cell.new" "${DIR}/cell"
fi
`;

export function prepareScript(): string {
	return `set -e
test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.zshenv"
mkdir -p "${DIR}"
cat > "$HOME/.zshrc" <<'YEN_CP'
${PATH_ZSHRC}YEN_CP
/bin/zsh -n "$HOME/.zshrc"
echo "installed_exe_sha256=$(shasum -a 256 "${APP_EXE}" | cut -d' ' -f1)"
echo "marker=cp-prepare"
`;
}

/** Launch the app on one case, read the cell its pane reports, end it by its pid and compare the files. */
export function caseScript(name: string): string {
	const files = PATH_CASES[name];
	if (!files) throw new Error("unsafe case");
	const written = Object.entries(files);
	// A launch may write Settings' own file; the others are the user's.
	const users = written.map(([path]) => path).filter((p) => p !== SUPPORT);
	return `set -e
if pgrep -x yen > /dev/null; then echo "app_running=yes"; exit 1; fi
cd "$HOME"
rm -f ${ALL_FILES.map((f) => `"${f}"`).join(" ")} "${DIR}/cell"
s="Library/Saved Application State/com.yenchat.yen.savedState"; test ! -e "$s" || /bin/rm -R "$s"
defaults delete com.yenchat.yen > /dev/null 2>&1 || true
defaults write com.yenchat.yen SUEnableAutomaticChecks -bool false
defaults write com.yenchat.yen com.yenchat.yen.persistentSessions -bool false
${written.map(([path, size]) => `mkdir -p "$(dirname "${path}")"; printf 'font-size = ${size}\\n' > "${path}"`).join("\n")}
state() { ${users.map((p) => `stat -f %Fm "${p}"; shasum -a 256 "${p}"`).join("; ") || ":"}; }
before=$(state)
open -a "${APP_PATH}"
pid=""; i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x yen | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
test -n "$pid"
echo "app_executable=$(ps -o comm= -p "$pid")"
i=0
while [ ! -e "${DIR}/cell" ] && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
echo "cell=$(cat "${DIR}/cell" 2> /dev/null || echo none)"
kill -TERM "$pid"
i=0; while kill -0 "$pid" 2> /dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended=no"; else echo "ended=term"; fi
after=$(state)
if [ -z "$before" ]; then echo "files=none"; elif [ "$before" = "$after" ]; then echo "files=unchanged"; else echo "files=changed"; fi
echo "marker=cp-${name}"
`;
}

export const pathPlanSha256 = (): string =>
	sha256(
		canonicalJson([
			prepareScript(),
			...CASE_NAMES.map((name) => caseScript(name)),
		]),
	);

export interface PathCase {
	cell: string;
	ended: string;
	files: string;
	from_installed: boolean;
}

export const caseOf = (kv: Map<string, string>): PathCase => ({
	cell: kv.get("cell") ?? "none",
	ended: kv.get("ended") ?? "none",
	files: kv.get("files") ?? "none",
	from_installed: kv.get("app_executable") === APP_EXE,
});

export interface PathRecord {
	id: string;
	kind: string;
	finished: boolean;
	plan_sha256: string;
	candidate: { commit: string; executable_sha256: string; tar_sha256: string };
	installed_exe_sha256: string;
	cleanup: Record<string, unknown>;
	cases: Record<string, PathCase>;
}

export interface PathFact {
	fact: string;
	holds: boolean;
	observed: string;
}

/** What the readings show; the 2 launches on Application Support say what 14 and 30 look like on this screen. */
export function pathFacts(r: PathRecord): PathFact[] {
	const cell = (name: string) => r.cases[name]?.cell ?? "none";
	const [none, fourteen, thirty] = ["none", "support-14", "support-30"].map(
		cell,
	);
	const known =
		[none, fourteen, thirty].every((c) => /^\d+x\d+$/.test(c ?? "")) &&
		new Set([none, fourteen, thirty]).size === 3;
	const observed = CASE_NAMES.map((n) => `${n} ${cell(n)}`).join(", ");
	return [
		{
			fact: "reads-yen-config",
			holds: known && cell("both") === fourteen,
			observed,
		},
		{
			fact: "ignores-ghostty",
			holds: known && cell("ghostty") === none,
			observed,
		},
		{
			fact: "files-unchanged",
			holds: ["ghostty", "both"].every(
				(n) => r.cases[n]?.files === "unchanged",
			),
			observed: CASE_NAMES.map((n) => `${n} ${r.cases[n]?.files}`).join(", "),
		},
	];
}

/** Why the record does not prove a run of this plan on the pinned candidate. */
export function pathFindings(r: PathRecord, pins: Pins): string[] {
	const pin = pins.candidate;
	const checks: [boolean, string][] = [
		[r.id === PATH_RUN && r.kind === PATH_KIND, "a record of another run"],
		[r.plan_sha256 === pathPlanSha256(), "a record of another plan"],
		[
			r.finished === true && r.cleanup?.deleted === true,
			"the run did not finish or left its clone",
		],
		[
			(["tar_sha256", "commit", "executable_sha256"] as const).every(
				(key) => r.candidate?.[key] === pin[key],
			) && r.installed_exe_sha256 === pin.executable_sha256,
			"not the pinned candidate",
		],
		...CASE_NAMES.map((name): [boolean, string] => {
			const seen = r.cases?.[name];
			return [
				seen?.from_installed === true && seen.ended === "term",
				`${name}: the installed app did not run to its end`,
			];
		}),
	];
	return checks.filter(([ok]) => !ok).map(([, why]) => why);
}

export function readPathRecord(root: string): PathRecord | null {
	const path = join(root, PATH_RECORD);
	return existsSync(path)
		? (JSON.parse(readFileSync(path, "utf8")) as PathRecord)
		: null;
}

/** The facts of the committed record as the row judgment reads them, and why the run does not stand. */
export function pathInputs(root: string): {
	scf: ScfRow[];
	notStanding: Map<string, string>;
} {
	const record = readPathRecord(root);
	if (!record)
		return {
			scf: [],
			notStanding: new Map([[PATH_RUN, "awaits its first record"]]),
		};
	const findings = pathFindings(record, readPins(root));
	return {
		scf: pathFacts(record).map(({ fact, holds, observed }) => ({
			run: PATH_RUN,
			session: "app",
			stage: "launch",
			fact,
			result: holds ? "holds" : "fails",
			cause: "none",
			observed,
			record: PATH_RECORD,
		})),
		notStanding: new Map(
			findings.length > 0 ? [[PATH_RUN, findings.join("; ")]] : [],
		),
	};
}
