// Find the gate predicates on overlay source paths (`yen-terminal/overlays/macos/`),
// the folder the tracked host takes over (`_docs/16-rebuild.md` → Build
// responsibilities). The generated-tree predicates are already listed by
// `gate-predicates.ts`; this adds the predicates whose input moves into the
// tracked project. A site is a line that tests a path's existence and names
// `overlays/macos` or a variable assigned from it in the same file.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { gateFiles, normalize } from "./gate-predicates";

export const OVERLAY_SOURCE = "yen-terminal/overlays/macos";

const LITERAL =
	/overlays\/macos(?![\w.-])|["']overlays["']\s*,\s*["']macos["']/;
const EXISTENCE = [
	/\b(?:existsSync|statSync|lstatSync|accessSync)\s*\(/,
	/\.(?:skipIf|if|todoIf|runIf)\s*\(/,
	/\[\[?\s+(?:!\s+)?-[edfxsLrwh]\s/,
	/\btest\s+(?:!\s+)?-[edfxsLrwh]\s/,
	/\bos\.path\.(?:exists|isdir|isfile)\s*\(/,
];
const ASSIGN =
	/^\s*(?:export\s+)?(?:local\s+|readonly\s+|const\s+|let\s+|var\s+)?([A-Za-z_][\w]*)\s*(?::[^=]+)?=\s*(.+)/;

export interface OverlaySite {
	file: string;
	line: number;
	text: string;
	ref: string;
}

function overlayVars(lines: string[]): Set<string> {
	const vars = new Set<string>();
	let grew = true;
	while (grew) {
		grew = false;
		for (const line of lines) {
			const m = ASSIGN.exec(line);
			if (!m || vars.has(m[1] as string)) continue;
			const value = m[2] as string;
			const viaVar = [...vars].some((v) =>
				new RegExp(`\\$\\{?${v}\\b|(?<![\\w$.])${v}(?![\\w$])`).test(value),
			);
			if (LITERAL.test(value) || viaVar) {
				vars.add(m[1] as string);
				grew = true;
			}
		}
	}
	return vars;
}

function refOf(line: string, vars: Set<string>): string | null {
	const lit = LITERAL.exec(line);
	if (lit) return lit[0];
	for (const v of vars)
		if (new RegExp(`\\$\\{?${v}\\b|(?<![\\w$.])${v}(?![\\w$])`).test(line))
			return v;
	return null;
}

export function fileOverlaySites(file: string, text: string): OverlaySite[] {
	const lines = text.split("\n");
	const vars = overlayVars(lines);
	const out: OverlaySite[] = [];
	for (const [i, raw] of lines.entries()) {
		const line = raw.trim();
		if (line.startsWith("#") || line.startsWith("//")) continue;
		if (!EXISTENCE.some((re) => re.test(line))) continue;
		const ref = refOf(line, vars);
		if (ref) out.push({ file, line: i + 1, text: normalize(line), ref });
	}
	return out;
}

/** Every overlay-source predicate in the gate files, the rebuild's own generators excluded. */
export function overlaySites(root: string): OverlaySite[] {
	return gateFiles(root)
		.filter((f) => !f.startsWith("scripts/rebuild/"))
		.flatMap((f) => fileOverlaySites(f, readFileSync(join(root, f), "utf8")));
}
