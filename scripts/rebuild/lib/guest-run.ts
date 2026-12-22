// The guest-side steps the guest runs share. Each function returns
// a script that runs inside the guest through `limactl shell ... /bin/sh -s`
// and prints `key=value` step markers; the harness requires each marker.
// Everything a step writes stays in RUN_DIR inside the disposable clone.

import { SNAPSHOT_PL, WINDOWS_JS } from "./guest-collect";

export const RUN_DIR = "/Users/Shared/yen-run";
export const APP_PATH = "/Applications/YEN.app";
/** The CLI the installed app bundles. */
export const BUNDLED_CLI = `${APP_PATH}/Contents/Resources/bin/yen`;

const write = (path: string, text: string, tag: string) =>
	`cat > "${path}" <<'${tag}'\n${text}\n${tag}\n`;

/** Names the sanitizer replaces; printed once, never committed. */
export function identifyScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
echo "home=$HOME"
echo "user=$(id -un)"
echo "host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
echo "hostname=$(hostname)"
echo "darwin_user=$(dirname "$(getconf DARWIN_USER_DIR)")"
echo "macos=$(sw_vers -productVersion)"
echo "build=$(sw_vers -buildVersion)"
echo "marker=identify"
`;
}

/** Install the collector programs into RUN_DIR. */
export function toolsScript(): string {
	return `set -e
mkdir -p "${RUN_DIR}/out"
${write(`${RUN_DIR}/snap.pl`, SNAPSHOT_PL, "YEN_PL")}
${write(`${RUN_DIR}/windows.js`, WINDOWS_JS, "YEN_JS")}
echo "marker=tools"
`;
}

/** Install a pushed fixture tarball into the home, after it is proven to be the committed fixture. */
export function fixtureScript(
	buildPath: string,
	tarSha: string,
	overlay: string[],
): string {
	if (!/^\/[A-Za-z0-9._/-]+$/.test(buildPath))
		throw new Error("unsafe build path");
	if (!/^[0-9a-f]{64}$/.test(tarSha)) throw new Error("bad tar digest");
	for (const line of overlay) {
		if (!/^[a-z-]+ = [A-Za-z0-9/._-]+$/.test(line))
			throw new Error(`unsafe config line ${line}`);
	}
	const F = `${RUN_DIR}/fixture`;
	const prefs = "Library/Preferences";
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/fixture.tgz" | cut -d' ' -f1)" = "${tarSha}"
echo "fixture_tar=verified"
mkdir -p "${F}"
tar -xzf "${RUN_DIR}/fixture.tgz" -C "${F}"
grep -rlF "${buildPath}" "${F}" | while IFS= read -r f; do B="${buildPath}" perl -pi -e 's/\\Q$ENV{B}\\E/$ENV{HOME}/g' "$f"; done
echo "fixture_build_path_left=$(grep -rlF "${buildPath}" "${F}" | wc -l | tr -d ' ')"
ditto "${F}" "$HOME"
for d in com.yenchat.yen com.yenchat.yen.debug; do
  rm -f "$HOME/${prefs}/$d.plist"
  defaults import "$d" "${F}/${prefs}/$d.plist"
done
n=0
find "${F}" -type f | while IFS= read -r f; do
  rel=\${f#${F}/}
  case "$rel" in ${prefs}/com.yenchat.yen*.plist) continue ;; esac
  cmp -s "$f" "$HOME/$rel" || echo "copy_mismatch=$rel"
done
echo "prefs_imported=$(defaults read com.yenchat.yen 2>/dev/null | grep -c ' = ' | tr -d ' ')"
${overlay.map((line) => `printf '%s\\n' '${line}' >> "$HOME/Library/Application Support/com.yenchat.yen/config.yen"`).join("\n")}
echo "overlay_lines=${overlay.length}"
echo "marker=fixture"
`;
}

/** Download, verify and install the app under test from a URL, with the expected SHA-256. */
export function installFromUrlScript(url: string, sha: string): string {
	if (!/^https:\/\/[A-Za-z0-9._/-]+\.dmg$/.test(url))
		throw new Error("unsafe artifact URL");
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
curl -fsSL --proto =https -o "${RUN_DIR}/app.dmg" "${url}"
${installDmgBody(sha)}`;
}

/** Install the app under test from a DMG already pushed to RUN_DIR/app.dmg. */
export function installPushedScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("bad artifact digest");
	return `set -e
${installDmgBody(sha)}`;
}

function installDmgBody(sha: string): string {
	return `test "$(shasum -a 256 "${RUN_DIR}/app.dmg" | cut -d' ' -f1)" = "${sha}"
echo "dmg_sha256=verified"
echo "quarantine=$(xattr "${RUN_DIR}/app.dmg" | grep -c quarantine || true)"
hdiutil attach -nobrowse -readonly -mountpoint "${RUN_DIR}/mnt" "${RUN_DIR}/app.dmg" > /dev/null
test ! -e "${APP_PATH}"
ditto "${RUN_DIR}/mnt/YEN.app" "${APP_PATH}"
hdiutil detach "${RUN_DIR}/mnt" > /dev/null
echo "gatekeeper=$(spctl -a -t exec "${APP_PATH}" > /dev/null 2>&1 && echo accepted || echo rejected)"
codesign --verify --deep --strict "${APP_PATH}"
echo "codesign=verified"
echo "bundle_id=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleIdentifier)"
echo "version=$(defaults read "${APP_PATH}/Contents/Info.plist" CFBundleShortVersionString)"
echo "marker=install"
`;
}

/** Write the persistent-sessions preference as a Boolean before launch and read its type back. */
export function sessionsScript(on: boolean): string {
	return `set -e
defaults write com.yenchat.yen com.yenchat.yen.persistentSessions -bool ${on ? "true" : "false"}
echo "sessions_type=$(defaults read-type com.yenchat.yen com.yenchat.yen.persistentSessions | awk '{print $NF}')"
echo "sessions_value=$(defaults read com.yenchat.yen com.yenchat.yen.persistentSessions)"
echo "marker=sessions"
`;
}

/**
 * Unpack the pushed CLI archive (`cli.tgz`: the checkout's `yen-cli/bin/yen`,
 * `lib` and `commands`) after checking its digest, prove every unpacked file
 * by digest, and prove the installed bundle still verifies.
 */
export function cliExtractScript(
	archiveSha256: string,
	fileSha256: Record<string, string>,
): string {
	if (!/^[0-9a-f]{64}$/.test(archiveSha256))
		throw new Error("bad CLI archive digest");
	const entries = Object.entries(fileSha256);
	if (entries.length === 0) throw new Error("no CLI file digests to check");
	const checks = entries.map(([path, digest]) => {
		if (!/^(bin\/yen|(lib|commands)\/[A-Za-z0-9_./-]+)$/.test(path))
			throw new Error(`unsafe CLI path ${path}`);
		if (!/^[0-9a-f]{64}$/.test(digest))
			throw new Error(`bad digest for ${path}`);
		return `test "$(shasum -a 256 "$R/${path}" | cut -d' ' -f1)" = "${digest}"`;
	});
	return `set -e
test "$(shasum -a 256 "${RUN_DIR}/cli.tgz" | cut -d' ' -f1)" = "${archiveSha256}"
echo "cli_archive=verified"
mkdir "${RUN_DIR}/cli"
tar -xzf "${RUN_DIR}/cli.tgz" -C "${RUN_DIR}/cli"
R="${RUN_DIR}/cli/yen-cli"
test -x "$R/bin/yen"
${checks.join("\n")}
echo "cli_files_checked=${entries.length}"
echo "cli_archive_files=$(find "$R" -type f | wc -l | tr -d ' ')"
codesign --verify --deep --strict "${APP_PATH}"
echo "installed_codesign=verified"
echo "marker=cli"
`;
}
