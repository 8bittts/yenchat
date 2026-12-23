// A checkout whose finalizer runs for real from its metadata to its feed. The
// app checks, the signing and the image are stand-ins with their own tests, and
// each tool that reaches Apple, GitHub or the keychain is a stand-in too.

import { spawnSync } from "node:child_process";
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	generateKeyPairSync,
	verify,
} from "node:crypto";
import {
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { manifestSha256 } from "../../scripts/rebuild/lib/capture-input";
import { pinSparkleTools } from "./sparkle-pins";

export const repoRoot = join(import.meta.dir, "../..");
export const APP = "pack/YEN.app";
export const PHASES = "scripts/lib/finalize-build-phases";
const FINALIZE = "yen-terminal/customizations/finalize-build.sh";
export const GENERATOR = "yen-terminal/customizations/generate-appcast.sh";
export const DELTA = "YEN9001-9000.delta";
/** The folder of a run with --no-upload lies outside every checkout. */
export const OUT = "../out";
export const IMAGE = "image of 9.001\n";
/** The file that makes an app another one than the pack's. */
export const OTHER = "Contents/Resources/other";

// A key made for this run signs in place of the release key.
const pair = generateKeyPairSync("ed25519");
const keyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
export const publicKey = pair.publicKey
	.export({ type: "spki", format: "der" })
	.subarray(-32)
	.toString("base64");

const temps: string[] = [];
/** What each kind of release was before its first test. */
const saved = new Map<(() => void) | undefined, string>();
let temp = "";
/** Test files that share a process share this module, so it forgets the folders. */
export function removeReleases() {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
	saved.clear();
	temp = "";
}

let root = "";
export let commit = "";
export const at = (path: string) => join(root, path);
export function put(path: string, text: string, mode = 0o644) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
	chmodSync(at(path), mode);
}
export const tool = (path: string, body: string) =>
	put(path, `#!/bin/bash\n${body}\n`, 0o755);

const infoPlist = () => {
	const rows = Object.entries({
		CFBundleShortVersionString: "9.001",
		CFBundleVersion: "9001",
		LSMinimumSystemVersion: "27.0",
		SUPublicEDKey: publicKey,
		YENCommit: commit.slice(0, 7),
	})
		.map(([key, value]) => `<key>${key}</key><string>${value}</string>`)
		.join("");
	return `<?xml version="1.0"?><plist version="1.0"><dict>${rows}</dict></plist>\n`;
};

/** Stand-ins for the tools that reach Apple, GitHub, the keychain or a disk image. */
function putTools() {
	tool(
		"bin/gh",
		`echo "$*" >> '${at("calls")}'
G='${at("github")}'
case "$1 $2" in
	api\\ */matching-refs/*) [ ! -f "$G/tag" ] || echo "refs/tags/\${2##*/}"; exit 0 ;;
	api\\ */commits/v*) cat "$G/tag"; exit 0 ;;
	release\\ view) [ ! -d "$G/assets" ] || { cd "$G/assets"; for f in *; do [ ! -f "$f" ] || printf '%s sha256:%s\\n' "$f" "$(shasum -a 256 < "$f" | cut -c1-64)"; done; exit 0; } ;;
	release\\ create) mkdir -p "$G/assets"; [ -f "$G/tag" ] || echo '${commit}' > "$G/tag" ;;
	release\\ upload)
		[ ! -f "$G/assets/$(basename "$4")" ] || case "$*" in *--clobber*) ;; *) echo "asset under the same name already exists" >&2; exit 1 ;; esac
		cp "$4" "$G/assets/" ;;
esac
[ "$1" = api ] && { echo "\${2##*/}"; exit 0; }
case "$2" in
	view) echo "release not found" >&2; exit 1 ;;
	list) echo v9.000 ;;
	download) while [ $# -gt 0 ]; do [ "$1" = --dir ] && echo old > "$2/yen-9000.dmg"; shift; done ;;
esac
exit 0`,
	);
	tool(
		"bin/curl",
		`echo "curl $*" >> '${at("calls")}'
case "$*" in
	*http_code*) for url; do :; done; [ -f '${at("github/assets")}'/"$(basename "$url")" ] && printf 200 || printf 404 ;;
	*-sIL*) for url; do :; done; echo "content-length: $(stat -f%z '${at("github/assets")}'/"$(basename "$url")")" ;;
esac`,
	);
	// The finalizer waits after a write and before it asks GitHub again, and it
	// flushes the disks of the whole Mac.
	tool("bin/sleep", "exit 0");
	tool("bin/sync", "exit 0");
	tool("bin/xcrun", "echo history");
	tool("bin/codesign", "exit 0");
	tool("bin/spctl", "exit 0");
	tool(
		"bin/hdiutil",
		`case "$*" in
	attach*-mountpoint*) while [ "$1" != -mountpoint ]; do shift; done; cp -R '${at("volume/YEN")}/.' "$2/" ;;
	attach*) printf '/dev/disk9s1\\tApple_HFS\\t%s\\n' '${at("volume/YEN")}' ;;
	detach*/yen-release-image.*) find "$2" -mindepth 1 -delete ;;
esac
exit 0`,
	);
	tool("tools/sparkle/bin/BinaryDelta", "exit 0");
	tool("tools/sparkle/bin/generate_keys", `echo '${publicKey}'`);
	put("key.pem", String(keyPem));
	put(
		"sign.ts",
		`import { sign } from "node:crypto";
import { readFileSync } from "node:fs";
const data = readFileSync(process.argv[2]);
console.log(\`sparkle:edSignature="\${sign(null, data, readFileSync("${at("key.pem")}")).toString("base64")}" length="\${data.length}"\`);
`,
	);
	tool(
		"tools/sparkle/bin/sign_update",
		`exec '${process.execPath}' '${at("sign.ts")}' "$1"`,
	);
	tool(
		"tools/sparkle/bin/generate_appcast",
		`while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; [ "$1" = --download-url-prefix ] && prefix="$2"; shift; done
printf 'delta' > "$1/${DELTA}"
signature=$('${at("tools/sparkle/bin/sign_update")}' "$1/${DELTA}" | sed 's/.*edSignature="\\([^"]*\\)".*/\\1/')
cat > "$out" <<XML
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:version>9001</sparkle:version><sparkle:deltas><enclosure url="\${prefix}${DELTA}" sparkle:deltaFrom="9000" length="5" sparkle:edSignature="$signature" /></sparkle:deltas></item></channel></rss>
XML`,
	);
}

/** A folder and its files, as clones that keep their times. */
function clone(from: string, to: string) {
	const r = spawnSync("/bin/cp", ["-cRp", from, to], { encoding: "utf8" });
	if (r.status !== 0) throw new Error(`cp: ${r.stderr}`);
}

/**
 * Make the checkout, and do `more` in it; call it before each test, from the
 * test file itself. The scripts hold their own paths, so each later test gets
 * the first one's files again at the same path.
 */
export function makeRelease(more?: () => void) {
	if (temp === "") {
		temp = realpathSync(mkdtempSync(join(tmpdir(), "yen-no-upload-")));
		temps.push(temp);
		root = join(temp, "checkout");
	} else rmSync(temp, { recursive: true });
	const copy = saved.get(more);
	if (copy) {
		clone(copy, temp);
		commit = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], {
			encoding: "utf8",
		}).stdout.trim();
		return;
	}
	mkdirSync(temp, { recursive: true });
	buildRelease();
	more?.();
	const first = `${temp}-${saved.size}`;
	temps.push(first);
	clone(temp, first);
	saved.set(more, first);
}

function buildRelease() {
	mkdirSync(root);
	for (const path of [
		"scripts/lib",
		"scripts/release/check-feed.ts",
		"scripts/release/check-packed-app.ts",
		"scripts/rebuild/lib",
		"lib/release-notes",
		"yen-cli/lib",
		FINALIZE,
		GENERATOR,
		"yen-app/inherited/macos/YEN.entitlements",
	]) {
		mkdirSync(dirname(at(path)), { recursive: true });
		cpSync(join(repoRoot, path), at(path), { recursive: true });
	}
	put("package.json", "{}\n");
	mkdirSync(at("tmp"));
	mkdirSync(at("home"));
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
	git("init", "-q");
	// The commit of the pack record holds an older version, so this release is an
	// ordinary one; candidate() makes it the release of the pack.
	put("public/stable/version.json", '{ "version": "9.000" }\n');
	git("add", "package.json", "public/stable/version.json");
	git("commit", "-qm", "fixture");
	commit = git("rev-parse", "HEAD");
	putTools();

	// The checks of a real app, its signatures and its image have their own tests.
	put("scripts/lib/verify-macos-floor.sh", "exit 0\n");
	put("scripts/12-verify-vendor-audit.sh", "exit 0\n");
	put(
		"scripts/lib/bundle-required-resources.sh",
		"verify_bundle_required_resources() { :; }\n",
	);
	put(
		"scripts/lib/bundle-entries.sh",
		`${readFileSync(join(repoRoot, "scripts/lib/bundle-entries.sh"), "utf8")}
verify_bundle_entries() { :; }
`,
	);
	put(`${PHASES}/03-sign.sh`, ":\n");
	put(
		`${PHASES}/04-dmg.sh`,
		`DMG_FILENAME="yen-\${VERSION_FILENAME}.dmg"
DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
printf '${IMAGE.trim()}\\n' > "$DMG_PATH"
`,
	);
	put(`${APP}/Contents/MacOS/yen`, "#!/bin/bash\n", 0o755);
	put(`${APP}/Contents/Resources/bin/yen`, "#!/bin/bash\n", 0o755);
	put(`${APP}/Contents/Info.plist`, infoPlist());
	put("volume/YEN/YEN.app/Contents/Info.plist", infoPlist());
	// What 04-dmg.sh puts beside the app.
	for (const name of [
		".DS_Store",
		".background/background.png",
		".background/background@2x.png",
	])
		put(`volume/YEN/${name}`, "x\n");
	symlinkSync("/Applications", at("volume/YEN/Applications"));
	// The records of the guest rehearsals; tests/552 has some that do not stand.
	put(
		"scripts/rebuild/125-guest-rehearsal.ts",
		`import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
const [check, release, folder] = process.argv.slice(2);
if (check !== "--check" || release !== "--release") process.exit(2);
const image = readFileSync(\`\${folder}/yen-9001.dmg\`);
console.log(\`RAN|guest-rehearsal|runs=5 archive=\${createHash("sha256").update(image).digest("hex")} findings=0\`);
`,
	);
	// 09 --shipped reads a real signed app; here a changed app has this file.
	put(
		"scripts/rebuild/09-signed-candidate.ts",
		`import { existsSync } from "node:fs";
const [mode, app] = process.argv.slice(2);
if (mode !== "--shipped" || !existsSync(\`\${app}/Contents/Info.plist\`)) process.exit(2);
if (existsSync(\`\${app}/${OTHER}\`)) {
	console.error("FINDING|signed-candidate|${OTHER}: not in the tested app");
	process.exit(1);
}
console.log("RAN|signed-candidate|shipped files=4 findings=0");
`,
	);
	put(
		"rebuild/build/candidate/pack.json",
		`${JSON.stringify({ commit, manifest_sha256: manifestSha256(at(APP)) })}\n`,
	);
	const generator = readFileSync(at(GENERATOR), "utf8");
	put(GENERATOR, generator.replaceAll("/Volumes/YEN", at("volume/YEN")), 0o755);

	// What the checkout holds before a release: the release that is live, and
	// the bumped version file.
	put(
		"public/stable/version.json",
		`${JSON.stringify({ version: "9.001", releaseDate: "2026-12-21", notes: "Short line", minOS: "26.0", sha256: "", url: "" }, null, 2)}\n`,
	);
	for (const name of ["version.sig", "appcast.xml", "yen-9000.dmg.sha256"])
		put(`public/stable/${name}`, `live ${name}\n`);
}

/** The lines that say what a folder holds: digest, name. */
export const digests = (folder: string) =>
	readdirSync(at(folder))
		.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
		.map((name) => {
			const bytes = readFileSync(at(`${folder}/${name}`));
			return `${createHash("sha256").update(bytes).digest("hex")}  ./${name}\n`;
		})
		.join("");

/** The pack is of a commit that holds the version of this release. */
export function candidate() {
	const git = (...args: string[]) =>
		spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
	git("commit", "-qam", "version");
	const gh = readFileSync(at("bin/gh"), "utf8");
	const before = commit;
	commit = git("rev-parse", "HEAD");
	put("bin/gh", gh.replaceAll(before, commit), 0o755);
	put(`${APP}/Contents/Info.plist`, infoPlist());
	put("volume/YEN/YEN.app/Contents/Info.plist", infoPlist());
	put(
		"rebuild/build/candidate/pack.json",
		JSON.stringify({ commit, manifest_sha256: manifestSha256(at(APP)) }),
	);
}

/** Gate 05 with only its judge of the release files, and its receipts. */
export const GATE_05 = `while [ $# -gt 1 ]; do [ "$1" = --app ] && app="$2"; [ "$1" = --release-dir ] && d="$2"; shift; done
feed=$(bun "$(dirname "$0")/release/check-feed.ts" "$d" "$app") || { echo "$feed"; exit 1; }
echo "RAN|consistency|download_links+appcast_xml checked=2 feed_files=\${feed##*files=}"
echo "RECEIPT gate=05-detect-failures ran=7 skipped=0 declared=7 result=PASS"`;

/** This shell without its own YEN names, which the finalizer judges. */
export function shell() {
	const env = { ...process.env };
	for (const name of Object.keys(env))
		if (/^_?YEN_/.test(name)) delete env[name];
	return env;
}
export const environment = (extra: Record<string, string> = {}) => ({
	...shell(),
	HOME: at("home"),
	TMPDIR: `${root}/tmp/`,
	PATH: `${at("bin")}:${dirname(process.execPath)}:${process.env.PATH}`,
	YEN_ZIP_NOTIFY: "off",
	YEN_RELEASE_URL_VERIFY_ATTEMPTS: "1",
	...extra,
});
export const finalize = (...args: string[]) => finalizeWith({}, ...args);
/** A run whose caller exported these variables. */
export const finalizeWith = (env: Record<string, string>, ...args: string[]) =>
	finalizeAloneWith(env, "--app", at(APP), "--commit", commit, ...args);
/** A run with these arguments alone. */
export const finalizeAlone = (...args: string[]) =>
	finalizeAloneWith({}, ...args);
export function finalizeAloneWith(
	env: Record<string, string>,
	...args: string[]
) {
	pinSparkleTools(root);
	const r = spawnSync("/bin/bash", [at(FINALIZE), ...args], {
		cwd: root,
		encoding: "utf8",
		env: environment(env),
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
export const calls = () =>
	existsSync(at("calls")) ? readFileSync(at("calls"), "utf8") : "";
export const contents = (folder: string) =>
	Object.fromEntries(
		readdirSync(at(folder))
			.sort()
			.map((name) => [name, readFileSync(at(`${folder}/${name}`), "utf8")]),
	);
export const signed = (data: string, signature: string) =>
	verify(
		null,
		Buffer.from(data),
		createPublicKey(createPrivateKey(keyPem)),
		Buffer.from(signature, "base64"),
	);
