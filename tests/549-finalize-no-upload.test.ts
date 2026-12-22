// `finalize-build.sh --no-upload <folder>` makes the signed release files for a
// rehearsal. It must leave a whole release in that folder, reach neither
// `gh release create` nor `gh release upload`, and leave public/stable as it is.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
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
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const APP = "pack/YEN.app";
const PHASES = "scripts/lib/finalize-build-phases";
const FINALIZE = "yen-terminal/customizations/finalize-build.sh";
const GENERATOR = "yen-terminal/customizations/generate-appcast.sh";
const DELTA = "YEN9001-9000.delta";
const IMAGE = "image of 9.001\n";

// A key made for this run signs in place of the release key.
const pair = generateKeyPairSync("ed25519");
const keyPem = pair.privateKey.export({ type: "pkcs8", format: "pem" });
const publicKey = pair.publicKey
	.export({ type: "spki", format: "der" })
	.subarray(-32)
	.toString("base64");

const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});

let root = "";
let commit = "";
const at = (path: string) => join(root, path);
function put(path: string, text: string, mode = 0o644) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
	chmodSync(at(path), mode);
}
const tool = (path: string, body: string) =>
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
	*http_code*) printf 200 ;;
	*-sIL*) echo "content-length: $(stat -f%z "${at("public/stable")}/$(basename "$2")")" ;;
esac`,
	);
	tool("bin/xcrun", "echo history");
	tool(
		"bin/hdiutil",
		`[ "$1" = attach ] && printf '/dev/disk9s1\\tApple_HFS\\t%s\\n' '${at("volume/YEN")}'\nexit 0`,
	);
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
cat > "$out" <<XML
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:version>9001</sparkle:version><sparkle:deltas><enclosure url="\${prefix}${DELTA}" sparkle:deltaFrom="9000" length="5" sparkle:edSignature="ZGVsdGE=" /></sparkle:deltas></item></channel></rss>
XML`,
	);
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "yen-no-upload-")));
	temps.push(root);
	for (const path of [
		"scripts/lib",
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
	git("add", "package.json");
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
	put("scripts/lib/bundle-entries.sh", "verify_bundle_entries() { :; }\n");
	put(`${PHASES}/03-sign.sh`, ":\n");
	put(
		`${PHASES}/04-dmg.sh`,
		`DMG_FILENAME="yen-\${VERSION_FILENAME}.dmg"
DMG_PATH="$RELEASE_DIR/$DMG_FILENAME"
printf '${IMAGE.trim()}\\n' > "$DMG_PATH"
`,
	);
	put(`${APP}/Contents/MacOS/yen`, "x\n", 0o755);
	put(`${APP}/Contents/Resources/bin/yen`, "x\n", 0o755);
	put(`${APP}/Contents/Info.plist`, infoPlist());
	put("volume/YEN/YEN.app/Contents/Info.plist", infoPlist());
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
});

const environment = (extra: Record<string, string> = {}) => ({
	...process.env,
	HOME: at("home"),
	TMPDIR: `${root}/tmp/`,
	PATH: `${at("bin")}:${dirname(process.execPath)}:${process.env.PATH}`,
	YEN_ZIP_NOTIFY: "off",
	...extra,
});
function finalize(...args: string[]) {
	const r = spawnSync(
		"/bin/bash",
		[at(FINALIZE), "--app", at(APP), "--commit", commit, ...args],
		{ cwd: root, encoding: "utf8", env: environment() },
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const calls = () =>
	existsSync(at("calls")) ? readFileSync(at("calls"), "utf8") : "";
const contents = (folder: string) =>
	Object.fromEntries(
		readdirSync(at(folder))
			.sort()
			.map((name) => [name, readFileSync(at(`${folder}/${name}`), "utf8")]),
	);
const signed = (data: string, signature: string) =>
	verify(
		null,
		Buffer.from(data),
		createPublicKey(createPrivateKey(keyPem)),
		Buffer.from(signature, "base64"),
	);

describe("a run with --no-upload", () => {
	test("leaves a whole release in the folder and publishes nothing", () => {
		const before = contents("public/stable");
		const r = finalize("--no-upload", at("out"));
		expect(r.status, r.out).toBe(0);

		expect(calls()).not.toMatch(/release (create|upload|edit|delete)/);
		expect(calls()).not.toContain("curl");
		expect(contents("public/stable")).toEqual(before);
		expect(r.out).toMatch(
			/RAN\|finalize-build\|uploaded=no files=6 sha256=[0-9a-f]{64} folder=/,
		);
		expect(r.out).not.toContain("Release packaged");
		expect(r.out).not.toContain("refuses to publish");

		const out = contents("out");
		expect(Object.keys(out)).toEqual([
			DELTA,
			"appcast.xml",
			"version.json",
			"version.sig",
			"yen-9001.dmg",
			"yen-9001.dmg.sha256",
		]);
		const file = (name: string) => out[name] ?? "";
		const feed = file("appcast.xml");
		const base = "https://github.com/8bittts/yenchat/releases/download/v9.001";
		expect(feed.match(/<item>/g)).toHaveLength(1);
		expect(feed).toContain("<sparkle:version>9001</sparkle:version>");
		expect(feed).toContain(`url="${base}/yen-9001.dmg"`);
		expect(feed).toContain(`url="${base}/${DELTA}"`);
		expect(feed).toContain(`length="${IMAGE.length}"`);
		const signature = feed.match(
			/x-apple-diskimage"\s+sparkle:edSignature="([^"]+)"/,
		)?.[1];
		expect(signed(file("yen-9001.dmg"), signature ?? "")).toBe(true);
		expect(signed(file("version.json"), file("version.sig"))).toBe(true);
		const version = JSON.parse(file("version.json"));
		expect(version.url).toBe(`${base}/yen-9001.dmg`);
		expect(version.sha256).toBe(file("yen-9001.dmg.sha256").trim());
		expect(version.minOS).toBe("27.0");
	});

	test("refuses to publish even when a phase asks for it", () => {
		for (const call of [
			"ensure_github_release v9.001 title notes",
			`upload_github_release_asset_retry image '${at("package.json")}' v9.001`,
		]) {
			const r = spawnSync(
				"/bin/bash",
				[
					"-c",
					`FINALIZE_NO_UPLOAD=/x; GITHUB_RELEASES_REPO=x/y; source '${at(`${PHASES}/02-services.sh`)}'; ${call}`,
				],
				{ encoding: "utf8", env: environment() },
			);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toContain("--no-upload refuses to publish");
		}
		expect(calls()).toBe("");
	});

	test("needs a new or empty folder outside public", () => {
		put("full/file", "x\n");
		for (const [args, reason] of [
			[["--no-upload"], "--no-upload needs a folder"],
			[["--no-upload", at("full")], "is not empty"],
			[["--no-upload", at("public/stable/new")], "public/stable"],
			[["--no-upload", at("package.json")], "is not a folder"],
		] as const) {
			const r = finalize(...args);
			expect(r.status).not.toBe(0);
			expect(r.out).toContain(reason);
		}
		expect(calls()).toBe("");
	});
});

test("a run without the option creates the release and uploads each file", () => {
	const r = finalize();
	expect(r.status, r.out).toBe(0);
	expect(calls()).toMatch(/^release create v9\.001 /m);
	for (const name of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA])
		expect(calls()).toContain(
			`release upload v9.001 ${at(`public/stable/${name}`)} `,
		);
	expect(r.out).toContain("Release packaged: v9.001");
});
