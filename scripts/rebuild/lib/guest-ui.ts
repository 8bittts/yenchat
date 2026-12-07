// Read-only samples of what a person would see in the guest, taken by the
// app watch (`_docs/16-rebuild.md` → Reference runs in the guest): the front
// app before the launch and at the end, whether the Accessibility prompt
// window is on screen, whether the window list names the app's windows, and
// whether a screen capture or a read of the privacy database works without a
// grant. Nothing here answers a dialog or changes a privacy setting, and the
// record keeps only bundle identifiers, counts and exit codes.

const FRONT_WS_JS = `ObjC.import('AppKit'); const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; a.isNil() ? '' : ObjC.unwrap(a.bundleIdentifier)`;

/**
 * The front app's bundle identifier, `none` when there is none, read two
 * ways: `front_<when>` from `lsappinfo`, and `front_ws_<when>` from
 * NSWorkspace through `osascript`; `front_apps_<when>` counts the apps
 * `lsappinfo` lists, so an empty answer is told apart from no session.
 */
export function frontAppScript(when: "before" | "after"): string {
	return `front_asn=$(lsappinfo front 2>/dev/null || true)
front_id=""
if [ -n "$front_asn" ]; then front_id=$(lsappinfo info -only bundleid "$front_asn" 2>/dev/null | sed -n 's/.*"CFBundleIdentifier"="\\([A-Za-z0-9.-]*\\)".*/\\1/p' | head -1); fi
echo "front_${when}=\${front_id:-none}"
echo "front_apps_${when}=$(lsappinfo list 2>/dev/null | grep -c 'ASN:' || true)"
front_ws=$(osascript -l JavaScript -e "${FRONT_WS_JS}" 2>/dev/null | grep -E '^[A-Za-z0-9.-]{1,80}$' | head -1 || true)
echo "front_ws_${when}=\${front_ws:-none}"
`;
}

/** A shell expression that prints the class of an error file's text: never the text. */
export function errorClassScript(file: string): string {
	return `if [ ! -s "${file}" ]; then echo none; elif grep -qi 'authorization denied\\|not permitted' "${file}"; then echo denied; elif grep -qi 'unable to open' "${file}"; then echo unable-to-open; elif grep -qi 'could not create image' "${file}"; then echo no-image; else echo other; fi`;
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
 * print exit codes, whether a file came out, and the class of each error. The capture
 * stays in the clone, which the harness deletes.
 */
export function grantProbeScript(dir: string): string {
	const tcc = (name: string, db: string) => `rc=0
sqlite3 -readonly "${db}" "select count(*) from access where service = 'kTCCServiceAccessibility'" > "${dir}/tcc-${name}.txt" 2> "${dir}/tcc-${name}-err.txt" || rc=$?
echo "tcc_${name}_exit=$rc"
echo "tcc_${name}_error=$(${errorClassScript(`${dir}/tcc-${name}-err.txt`)})"
`;
	return `rc=0
screencapture -x "${dir}/ui-shot.png" 2> "${dir}/ui-shot-err.txt" || rc=$?
echo "screencapture_exit=$rc"
echo "screencapture_file=$(if [ -s "${dir}/ui-shot.png" ]; then echo yes; else echo no; fi)"
echo "screencapture_error=$(${errorClassScript(`${dir}/ui-shot-err.txt`)})"
${tcc("user", "$HOME/Library/Application Support/com.apple.TCC/TCC.db")}${tcc("system", "/Library/Application Support/com.apple.TCC/TCC.db")}`;
}

export interface UiFacts {
	front_before: string;
	front_after: string;
	front_ws_before: string;
	front_ws_after: string;
	front_apps_before: number;
	ax_prompt_windows: number;
	app_window_titles: number;
	screencapture: { exit: number; file: boolean; error: string };
	privacy_db_read: {
		user_exit: number;
		user_error: string;
		system_exit: number;
		system_error: string;
	};
}

const BUNDLE = /^(none|[A-Za-z0-9.-]{1,80})$/;
const ERROR_CLASSES = ["none", "denied", "unable-to-open", "no-image", "other"];

function reader(watched: Map<string, string>) {
	const pick = (key: string, ok: (v: string) => boolean, what: string) => {
		const v = watched.get(key) ?? "";
		if (!ok(v)) throw new Error(`${key} is not ${what}`);
		return v;
	};
	return {
		id: (key: string) =>
			pick(key, (v) => BUNDLE.test(v), "a bundle identifier"),
		count: (key: string) =>
			Number(pick(key, (v) => /^\d+$/.test(v), "a count")),
		error: (key: string) =>
			pick(key, (v) => ERROR_CLASSES.includes(v), "an error class"),
	};
}

/** The UI samples of a watch; throws when one is missing or malformed. */
export function uiFactsOf(watched: Map<string, string>): UiFacts {
	const { id, count, error } = reader(watched);
	return {
		front_before: id("front_before"),
		front_after: id("front_after"),
		front_ws_before: id("front_ws_before"),
		front_ws_after: id("front_ws_after"),
		front_apps_before: count("front_apps_before"),
		ax_prompt_windows: count("ax_prompt_windows"),
		app_window_titles: count("app_window_titles"),
		screencapture: {
			exit: count("screencapture_exit"),
			file: watched.get("screencapture_file") === "yes",
			error: error("screencapture_error"),
		},
		privacy_db_read: {
			user_exit: count("tcc_user_exit"),
			user_error: error("tcc_user_error"),
			system_exit: count("tcc_system_exit"),
			system_error: error("tcc_system_error"),
		},
	};
}
