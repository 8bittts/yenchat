// The engine themes the app bundles beside the curated set
// (`_docs/02-design-system.md` → Bundling). 1.313 bundles the curated themes
// only, so each other theme is a path its bundle lacks. The list comes from
// `yen-app/engine-share.json`, which declares each theme file of the engine by
// digest: a path outside it, and other bytes at one of its paths, are not this
// feature.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ENGINE_SHARE_FILE, type EngineDecl } from "./tracked-host";

const SHARE = "yen/themes/";
export const THEMES_DIR = "Contents/Resources/yen/themes";
export const THEMES_PHASE = "scripts/lib/bundle-resource-phases/01-themes.sh";
/** The engine's name of a theme and the name `01-themes.sh` ships it under. */
export const RENAMED_THEME = {
	engine: "Ghostty Default Style Dark",
	shipped: "YEN Default Style Dark",
};

export interface EngineTheme {
	/** The file name in the app bundle. */
	name: string;
	/** The path in the app bundle. */
	path: string;
	sha256: string;
}

/** Every theme the engine declares, as the app bundles it. */
export function engineThemes(root: string): EngineTheme[] {
	const share = JSON.parse(
		readFileSync(join(root, ENGINE_SHARE_FILE), "utf8"),
	) as EngineDecl;
	const themes = share.files
		.filter((f) => f.path.startsWith(SHARE))
		.map((f) => {
			const own = f.path.slice(SHARE.length);
			// An accented name ships decomposed, as the HFS+ release image stores it.
			const name = (
				own === RENAMED_THEME.engine ? RENAMED_THEME.shipped : own
			).normalize("NFD");
			return { name, path: `${THEMES_DIR}/${name}`, sha256: f.sha256 };
		});
	if (themes.length === 0)
		throw new Error(`${ENGINE_SHARE_FILE} declares no theme`);
	return themes;
}

/** The engine themes a bundle with the paths `reference` lacks. */
export function addedThemes(
	root: string,
	reference: Iterable<string>,
): EngineTheme[] {
	const held = new Set(reference);
	return engineThemes(root).filter((t) => !held.has(t.path));
}
