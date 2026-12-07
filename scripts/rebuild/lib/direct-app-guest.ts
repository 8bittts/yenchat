// The guest-side steps of the direct pane app run (`_docs/16-rebuild.md` →
// Direct pane app). Each function returns a script that runs inside the
// disposable clone through `limactl shell ... /bin/sh -s` and prints
// `key=value` markers; 79-direct-guest.ts requires each step's marker. The
// scripts install the two bundles the build packed, run the negative control
// directly and through `open`, and run the app's self-test through `open` in
// the logged-in session. They change no Gatekeeper, SIP or TCC setting,
// answer no dialog, post no event and record no window title or pixel.

import { BUNDLE_NAME, EXECUTABLE, EXECUTABLE_PATH } from "./direct-app";
import { RUN_DIR } from "./guest-run";
import {
	frontAppScript,
	grantProbeScript,
	windowFactsScript,
} from "./guest-ui";

export const INSTALLED_APP = `/Applications/${BUNDLE_NAME}`;
export const MISMATCH_APP = `${RUN_DIR}/mismatch/${BUNDLE_NAME}`;
export const REPORT = `${RUN_DIR}/report.json`;
/** Seconds the harness waits for the app's window marker and for its exit. */
export const SELF_TEST_LIMIT_SECONDS = 180;

function digest(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad archive digest");
	return sha;
}

/**
 * Unpack both archives after checking their digests: the app into
 * /Applications, the negative control into RUN_DIR. Records the quarantine
 * attribute, Gatekeeper's and codesign's answers, the ad hoc signature and
 * each executable's digest.
 */
export function installScript(appSha: string, mismatchSha: string): string {
	const R = RUN_DIR;
	return `set -e
test "$(shasum -a 256 "${R}/app.tgz" | cut -d' ' -f1)" = "${digest(appSha)}"
echo "app_archive=verified"
test "$(shasum -a 256 "${R}/mismatch.tgz" | cut -d' ' -f1)" = "${digest(mismatchSha)}"
echo "mismatch_archive=verified"
test ! -e "${INSTALLED_APP}"
mkdir -p "${R}/app" "${R}/mismatch"
tar -xzf "${R}/app.tgz" -C "${R}/app"
tar -xzf "${R}/mismatch.tgz" -C "${R}/mismatch"
ditto "${R}/app/${BUNDLE_NAME}" "${INSTALLED_APP}"
echo "app_quarantine=$(xattr -r "${INSTALLED_APP}" | grep -c com.apple.quarantine || true)"
echo "gatekeeper=$(spctl -a -t exec "${INSTALLED_APP}" > /dev/null 2>&1 && echo accepted || echo rejected)"
echo "codesign=$(codesign --verify --deep --strict "${INSTALLED_APP}" > /dev/null 2>&1 && echo verified || echo failed)"
echo "signature=$(codesign -dv "${INSTALLED_APP}" 2>&1 | grep -q '^Signature=adhoc$' && echo adhoc || echo other)"
echo "bundle_id=$(defaults read "${INSTALLED_APP}/Contents/Info.plist" CFBundleIdentifier)"
echo "app_executable_sha256=$(shasum -a 256 "${INSTALLED_APP}/${EXECUTABLE_PATH}" | cut -d' ' -f1)"
echo "mismatch_executable_sha256=$(shasum -a 256 "${MISMATCH_APP}/${EXECUTABLE_PATH}" | cut -d' ' -f1)"
echo "marker=install"
`;
}

/** The two versions of a refusal line in `file`, as `<key>_header` and `<key>_linked`. */
function refusalFields(file: string, key: string): string {
	const re =
		"^yen-direct: refusing to start: compiled against libghostty-vt \\([0-9A-Za-z.+-]*\\), the linked library is \\([0-9A-Za-z.+-]*\\)$";
	return `echo "${key}_header=$(head -1 "${file}" | sed -n 's/${re}/\\1/p')"
echo "${key}_linked=$(head -1 "${file}" | sed -n 's/${re}/\\2/p')"
echo "${key}_lines=$(grep -c . "${file}" || true)"
`;
}

/** Windows of the session owned by the app, by its process name or bundle name. */
const OWNED_WINDOWS = `grep -c '"owner":"\\(${EXECUTABLE}\\|YEN Direct\\)"' "${RUN_DIR}/windows-now.txt" || true`;

/**
 * The negative control: the mismatch build run directly (its exit status and
 * refusal line), then launched through `open -W` with its standard error in
 * a file; then the window list and the process table must hold none of it,
 * and it must have written no report.
 */
export function mismatchScript(): string {
	const R = RUN_DIR;
	return `set -e
if pgrep -x ${EXECUTABLE} > /dev/null; then echo "app_before=yes"; exit 1; fi
rc=0
"${MISMATCH_APP}/${EXECUTABLE_PATH}" --self-test "${R}/mismatch-report.json" > "${R}/mismatch-out.txt" 2> "${R}/mismatch-err.txt" || rc=$?
echo "direct_exit=$rc"
echo "direct_out_bytes=$(wc -c < "${R}/mismatch-out.txt" | tr -d ' ')"
${refusalFields(`${R}/mismatch-err.txt`, "direct")}( open -W -n -a "${MISMATCH_APP}" --stderr "${R}/mismatch-open-err.txt" --args --self-test "${R}/mismatch-report.json" > /dev/null 2>&1; echo "$?" > "${R}/mismatch-open-exit.txt" ) &
opener=$!
i=0; while kill -0 "$opener" 2>/dev/null && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
if kill -0 "$opener" 2>/dev/null; then echo "open_returned=no"; kill "$opener" 2>/dev/null || true; else echo "open_returned=yes"; fi
echo "open_exit=$(cat "${R}/mismatch-open-exit.txt" 2>/dev/null || echo none)"
${refusalFields(`${R}/mismatch-open-err.txt`, "open")}osascript -l JavaScript "${R}/windows.js" > "${R}/windows-now.txt" 2>/dev/null || true
echo "windows_listed=$(grep -c '"owner"' "${R}/windows-now.txt" || true)"
echo "mismatch_windows=$(${OWNED_WINDOWS})"
echo "mismatch_processes=$(pgrep -x ${EXECUTABLE} | wc -l | tr -d ' ')"
echo "mismatch_report=$(test -e "${R}/mismatch-report.json" && echo yes || echo no)"
echo "marker=mismatch"
`;
}

/**
 * The self-test: an empty `.zshrc` when the guest home has none (so the
 * login shell starts without the new-user prompt), then `open -a` with
 * `--self-test`. While the app holds its window open after the driven steps,
 * the script samples the window list (owner and count, never titles), the
 * front app and the grant probes, then acknowledges, and waits for the app
 * to write its report and end.
 */
export function selfTestScript(): string {
	const R = RUN_DIR;
	const limit = SELF_TEST_LIMIT_SECONDS * 2;
	return `set -e
if pgrep -x ${EXECUTABLE} > /dev/null; then echo "app_before=yes"; exit 1; fi
if [ -e "$HOME/.zshrc" ]; then echo "zshrc_present=yes"; else : > "$HOME/.zshrc"; echo "zshrc_present=no"; fi
rm -f "${REPORT}" "${REPORT}.window" "${REPORT}.ack"
${frontAppScript("before")}open -a "${INSTALLED_APP}" --args --self-test "${REPORT}" 2> "${R}/open-stderr.txt" || echo "open_failed=yes"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 60 ]; do pid=$(pgrep -x ${EXECUTABLE} | head -1 || true); [ -n "$pid" ] || sleep 0.5; i=$((i+1)); done
if [ -n "$pid" ]; then echo "app_pid_recorded=yes"; else echo "app_pid_recorded=no"; fi
i=0
while [ -n "$pid" ] && [ ! -e "${REPORT}.window" ] && kill -0 "$pid" 2>/dev/null && [ $i -lt ${limit} ]; do sleep 0.5; i=$((i+1)); done
echo "window_marker=$(test -e "${REPORT}.window" && echo yes || echo no)"
osascript -l JavaScript "${R}/windows.js" > "${R}/app-windows.txt" 2>/dev/null || true
echo "windows_listed=$(grep -c '"owner"' "${R}/app-windows.txt" || true)"
echo "app_windows=$(grep -c "\\"pid\\":\${pid:-0},\\"layer\\":0," "${R}/app-windows.txt" || true)"
echo "app_window_owner=$(grep "\\"pid\\":\${pid:-0}," "${R}/app-windows.txt" | sed -n 's/.*"owner":"\\([A-Za-z ]*\\)".*/\\1/p' | sort -u | head -1 | tr ' ' '_')"
${windowFactsScript(R)}${frontAppScript("after")}${grantProbeScript(R)}: > "${REPORT}.ack"
i=0
while [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && [ $i -lt ${limit} ]; do sleep 0.5; i=$((i+1)); done
if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
  echo "app_ended=no"; kill -TERM "$pid" 2>/dev/null || true
else echo "app_ended=yes"; fi
echo "report_written=$(test -s "${REPORT}" && echo yes || echo no)"
echo "app_processes_after=$(pgrep -x ${EXECUTABLE} | wc -l | tr -d ' ')"
echo "crash_reports=$(find "$HOME/Library/Logs/DiagnosticReports" -type f -iname '${EXECUTABLE}*' 2>/dev/null | wc -l | tr -d ' ')"
echo "marker=self-test"
`;
}
