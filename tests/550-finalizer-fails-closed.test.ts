// A release run that fails must say why, exit non-zero, publish nothing, and
// leave public/stable as it was: the live release, or the whole new one.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync, rmSync } from "node:fs";
import {
	APP,
	at,
	calls,
	contents,
	DELTA,
	environment,
	finalize,
	GENERATOR,
	makeRelease,
	PHASES,
	put,
	removeReleases,
	tool,
} from "./fixtures/finalizer-release";

setDefaultTimeout(60_000);
afterAll(removeReleases);

let before: Record<string, string> = {};
beforeEach(() => {
	makeRelease();
	before = contents("public/stable");
});

/** A run that must stop with `reason`, before it publishes or changes a file. */
function stops(reason: string) {
	const r = finalize();
	expect(r.status, r.out).not.toBe(0);
	expect(r.out).toContain(reason);
	expect(calls()).not.toMatch(/release (create|upload)/);
	expect(contents("public/stable")).toEqual(before);
	return r.out;
}
/** `sign_update` that does `body` for the image and signs any other file. */
const signsImageWith = (body: string) => {
	const real = readFileSync(at("tools/sparkle/bin/sign_update"), "utf8");
	put(
		"tools/sparkle/bin/sign_update",
		real.replace("\n", `\ncase "$1" in *.dmg) ${body} ;; esac\n`),
		0o755,
	);
};

describe("the feed", () => {
	test.each([
		["codesign", "code object is not signed at all", ""],
		[
			"xcrun",
			"does not have a ticket stapled",
			'[ "$1" = stapler ] || exec echo history',
		],
		["spctl", "rejected", ""],
	])("is not made for an image that %s refuses", (name, cause, first) => {
		tool(`bin/${name}`, `${first}\necho '${cause}' >&2; exit 3`);
		expect(stops("ERROR: yen-9001.dmg is not")).toContain(cause);
	});

	test("does not pass with a delta that another key signed", () => {
		const real = readFileSync(at("tools/sparkle/bin/generate_appcast"), "utf8");
		put(
			"tools/sparkle/bin/generate_appcast",
			real.replace(/^signature=.*$/m, "signature=ZGVsdGE="),
			0o755,
		);
		stops(`the signature of ${DELTA} is not by the key of the installed app`);
	});

	test("is not made for another image than version.json names", () => {
		appendFileSync(
			at(`${PHASES}/05-metadata.sh`),
			'\necho more >> "$DMG_PATH"\n',
		);
		stops("yen-9001.dmg is not the image version.json names");
	});

	test("says why the image cannot be mounted or signed", () => {
		signsImageWith('echo "no key for you" >&2; exit 4');
		stops("no key for you");
		tool(
			"bin/hdiutil",
			'echo "attach failed: image not recognized" >&2; exit 1',
		);
		stops("attach failed: image not recognized");
	});

	test("is not made by a generator that was told to stop", () => {
		put("public/stable/yen-9001.dmg", "image\n");
		const sha = new Bun.CryptoHasher("sha256").update("image\n").digest("hex");
		put(
			"public/stable/version.json",
			(before["version.json"] ?? "")
				.replace('"sha256": ""', `"sha256": "${sha}"`)
				.replace("26.0", "27.0"),
		);
		const gh = readFileSync(at("bin/gh"), "utf8");
		put(
			"bin/gh",
			gh.replace("download)", 'download) kill -TERM "$PPID";'),
			0o755,
		);
		const r = spawnSync("/bin/bash", [at(GENERATOR)], {
			encoding: "utf8",
			env: environment(),
		});
		expect(r.status, `${r.stdout}${r.stderr}`).toBe(143);
		expect(contents("public/stable")["appcast.xml"]).toBe(
			before["appcast.xml"],
		);
	});
});

test("a version.json signature that does not verify stops the run", () => {
	tool(
		"tools/sparkle/bin/sign_update",
		`echo 'sparkle:edSignature="${Buffer.alloc(64).toString("base64")}" length="1"'`,
	);
	stops("version.json signature does not verify");
});

test("a packed app with a changed file is not signed", () => {
	appendFileSync(at(`${APP}/Contents/Resources/bin/yen`), "more\n");
	expect(stops("the app is not the one that pack.json names")).not.toContain(
		"Computing checksum",
	);
});

test("a commit that GitHub does not have stops the run before it signs", () => {
	const gh = readFileSync(at("bin/gh"), "utf8");
	put(
		"bin/gh",
		gh.replace(
			'[ "$1" = api ] && {',
			'[ "$1" = api ] && { echo "HTTP 422: No commit found" >&2; exit 1;',
		),
		0o755,
	);
	expect(stops("is not on GitHub")).not.toContain("Computing checksum");
	expect(finalize("--no-upload", at("out")).status).toBe(0);
});

describe("a script that does not parse stops the run", () => {
	test("when it is the last phase, before the first one runs", () => {
		appendFileSync(at(`${PHASES}/07-upload.sh`), "\nif [\n");
		expect(stops("07-upload.sh")).not.toContain("RAN|host-app-commit");
	});

	test("when a phase loads it", () => {
		appendFileSync(at("scripts/lib/release-constants.sh"), "\nif [\n");
		stops("ERROR: the run ended before its last step");
	});
});

test("an image that fails leaves the live release files", () => {
	put(
		`${PHASES}/04-dmg.sh`,
		'echo x > "$RELEASE_DIR/yen-9001.dmg"; echo "ERROR: no notary ticket"; exit 1\n',
	);
	stops("no notary ticket");
});

test("a failed upload leaves the live release files", () => {
	const gh = readFileSync(at("bin/gh"), "utf8");
	put(
		"bin/gh",
		gh.replace(
			'case "$2" in',
			'case "$2" in\n\tupload) echo "HTTP 422" >&2; exit 1 ;;',
		),
		0o755,
	);
	const r = finalize();
	expect(r.status).not.toBe(0);
	expect(r.out).toContain("HTTP 422");
	expect(contents("public/stable")).toEqual(before);
});

test("a release replaces the live release files with a whole set", () => {
	put("public/stable/YEN9000-8999.delta", "old\n");
	const r = finalize();
	expect(r.status, r.out).toBe(0);
	const after = contents("public/stable");
	expect(Object.keys(after)).toEqual([
		DELTA,
		"appcast.xml",
		"version.json",
		"version.sig",
		"yen-9001.dmg",
		"yen-9001.dmg.sha256",
	]);
	for (const name of ["appcast.xml", "version.json", "version.sig"])
		expect(after[name]).not.toBe(before[name]);
	rmSync(at("public"), { recursive: true });
});
