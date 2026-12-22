// Names of files a host build compiles that are not tracked
// (`_docs/16-rebuild.md` → Tracked host).

/**
 * The name of a source Xcode generated into a target's DerivedSources folder,
 * such as the asset-symbol file `actool` writes, so a host build and the
 * reference build name it alike; undefined for any other path.
 */
export function derivedName(abs: string): string | undefined {
	const m = /\/DerivedSources\/([^/]+)$/.exec(abs);
	return m ? `derived:${m[1]}` : undefined;
}
