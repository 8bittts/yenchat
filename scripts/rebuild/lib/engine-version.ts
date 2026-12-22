// The version the terminal engine reports for an app version, as
// `get_version_semver` in scripts/lib/version-utils.sh passes it to the
// engine build: X.0.<track> for release X.TTT.

export function engineVersion(version: string | undefined): string | null {
	const m = /^([1-9]\d*)\.(\d{3})$/.exec(version ?? "");
	return m ? `${m[1]}.0.${Number(m[2])}` : null;
}
