// Read-only samples of what a person would see in the guest, taken by the
// app watch (`_docs/16-rebuild.md` → Reference runs in the guest): the front
// app before the launch and at the end, whether the Accessibility prompt
// window is on screen, whether the window list names the app's windows, and
// whether a screen capture or a read of the privacy database works without a
// grant. Nothing here answers a dialog or changes a privacy setting, and the
// record keeps only bundle identifiers, counts and exit codes.

/** The front app's bundle identifier as a `front_<when>` marker, `none` when there is none. */
export function frontAppScript(when: "before" | "after"): string {
	return `front_asn=$(lsappinfo front 2>/dev/null || true)
front_id=""
if [ -n "$front_asn" ]; then front_id=$(lsappinfo info -only bundleid "$front_asn" 2>/dev/null | sed -n 's/.*"CFBundleIdentifier"="\\([A-Za-z0-9.-]*\\)".*/\\1/p' | head -1); fi
echo "front_${when}=\${front_id:-none}"
`;
}

/**
 * The window-list facts of the end sample (`<dir>/app-windows.txt`, one JSON
 * object per window): the Accessibility prompt's windows and the app's
 * windows that carry a title, which the list gives only with a grant.
 */
export function windowFactsScript(dir: string): string {
	return `echo "ax_prompt_windows=$(grep -c '"owner":"universalAccessAuthWarn"' "${dir}/app-windows.txt" || true)"
echo "app_window_titles=$(grep "\\"pid\\":\${pid:-0}," "${dir}/app-windows.txt" | grep -vc '"name":""' || true)"
`;
}

/**
 * Try a screen capture and a read of both privacy databases without a grant;
 * print exit codes, whether a file came out, and a count only. The capture
 * stays in the clone, which the harness deletes.
 */
export function grantProbeScript(dir: string): string {
	const tcc = (name: string, db: string) => `rc=0
sqlite3 -readonly "${db}" "select count(*) from access where service = 'kTCCServiceAccessibility'" > "${dir}/tcc-${name}.txt" 2> "${dir}/tcc-${name}-err.txt" || rc=$?
echo "tcc_${name}_exit=$rc"
echo "tcc_${name}_denied=$(grep -ci 'authorization denied\\|not permitted' "${dir}/tcc-${name}-err.txt" || true)"
`;
	return `rc=0
screencapture -x "${dir}/ui-shot.png" 2> "${dir}/ui-shot-err.txt" || rc=$?
echo "screencapture_exit=$rc"
echo "screencapture_file=$(if [ -s "${dir}/ui-shot.png" ]; then echo yes; else echo no; fi)"
echo "screencapture_stderr_lines=$(wc -l < "${dir}/ui-shot-err.txt" | tr -d ' ')"
${tcc("user", "$HOME/Library/Application Support/com.apple.TCC/TCC.db")}${tcc("system", "/Library/Application Support/com.apple.TCC/TCC.db")}`;
}

export interface UiFacts {
	front_before: string;
	front_after: string;
	ax_prompt_windows: number;
	app_window_titles: number;
	screencapture: { exit: number; file: boolean };
	privacy_db_read: { user_exit: number; system_exit: number };
}

const BUNDLE = /^(none|[A-Za-z0-9.-]{1,80})$/;

/** The UI samples of a watch; throws when one is missing or malformed. */
export function uiFactsOf(watched: Map<string, string>): UiFacts {
	const id = (key: string) => {
		const v = watched.get(key) ?? "";
		if (!BUNDLE.test(v)) throw new Error(`${key} is not a bundle identifier`);
		return v;
	};
	const count = (key: string) => {
		const v = watched.get(key) ?? "";
		if (!/^\d+$/.test(v)) throw new Error(`${key} is not a count`);
		return Number(v);
	};
	return {
		front_before: id("front_before"),
		front_after: id("front_after"),
		ax_prompt_windows: count("ax_prompt_windows"),
		app_window_titles: count("app_window_titles"),
		screencapture: {
			exit: count("screencapture_exit"),
			file: watched.get("screencapture_file") === "yes",
		},
		privacy_db_read: {
			user_exit: count("tcc_user_exit"),
			system_exit: count("tcc_system_exit"),
		},
	};
}
