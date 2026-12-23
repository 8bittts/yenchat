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
	commit,
	contents,
	DELTA,
	environment,
	finalize,
	GATE_05,
	GENERATOR,
	makeRelease,
	OUT,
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
	// An answer that names no commit is no proof either.
	put(
		"bin/gh",
		gh.replace('[ "$1" = api ] && {', '[ "$1" = api ] && { exit 0;'),
		0o755,
	);
	stops("is not on GitHub");
	expect(finalize("--no-upload", at(OUT)).status).toBe(0);
});

describe("a script that does not parse stops the run", () => {
	test("when it is the last phase, before the first one runs", () => {
		appendFileSync(at(`${PHASES}/07-upload.sh`), "\nif [\n");
		expect(stops("07-upload.sh")).not.toContain("RAN|host-app-commit");
	});

	test("when it is the generator, before the first phase runs", () => {
		const text = readFileSync(at(GENERATOR), "utf8");
		const line = "# Get DMG file size\n";
		const below = text.replace(
			"# Sign the DMG update",
			`if [ 1 = 1 ]; then ) fi\n${line}`,
		);
		expect(below).not.toBe(text);
		put(GENERATOR, below, 0o755);
		expect(stops("generate-appcast.sh")).not.toContain("RAN|host-app-commit");
		const r = spawnSync("/bin/bash", [at(GENERATOR)], {
			encoding: "utf8",
			env: environment(),
		});
		expect(r.status).not.toBe(0);
	});

	test("when a phase loads it", () => {
		appendFileSync(at("scripts/lib/signing-constants.sh"), "\nif [\n");
		stops("ERROR: the run ended before its last step");
	});
});

test("a judge of the feed that does nothing, or judged another build, stops the run", () => {
	put("scripts/release/check-feed.ts", "");
	stops("left no receipt");
	put(
		"scripts/release/check-feed.ts",
		'console.log("RAN|release-feed|build=9000 files=2");\n',
	);
	stops("left no receipt");
});

test("a release without its delta says why", () => {
	tool(
		"tools/sparkle/bin/generate_appcast",
		"echo 'no past version is readable' >&2; exit 1",
	);
	const r = finalize("--no-upload", at(OUT));
	expect(r.status, r.out).toBe(0);
	expect(Object.keys(contents(OUT))).not.toContain(DELTA);
	expect(r.out).toContain("WARNING: delta generation failed");
	expect(r.out).toContain("no past version is readable");
});

describe("the version signature", () => {
	test("is not made when sign_update goes after the preflight", () => {
		put(`${PHASES}/03-sign.sh`, 'rm "$SPARKLE_SIGN_TOOL"\n');
		stops("ERROR: Failed to sign version.json");
	});

	test("is not made when sign_update cannot read the key, and the run says why", () => {
		const real = readFileSync(at("tools/sparkle/bin/sign_update"), "utf8");
		put(
			`${PHASES}/03-sign.sh`,
			`cat > "$SPARKLE_SIGN_TOOL" <<'TOOL'\n${real.replace("\n", "\ncase \"$1\" in *version.json) echo 'the keychain is locked' >&2; exit 3 ;; esac\n")}TOOL\n`,
		);
		expect(stops("ERROR: Failed to sign version.json")).toContain(
			"the keychain is locked",
		);
	});
});

describe("a phase that returns early", () => {
	test.each([
		["05-metadata.sh", "ERROR: Appcast generation failed"],
		["06-appcast.sh", "appcast.xml"],
	])("%s stops both kinds of run", (phase, reason) => {
		put(`${PHASES}/${phase}`, "return 0\n");
		stops(reason);
		const r = finalize("--no-upload", at(OUT));
		expect(r.out).toContain(reason);
		expect(r.out).not.toContain("RAN|finalize-build");
		expect(r.status).toBe(1);
	});

	test("07-upload.sh leaves no receipt of an upload", () => {
		put(`${PHASES}/07-upload.sh`, "return 0\n");
		stops("did not move to public/stable");
		expect(finalize().out).not.toContain("RAN|finalize-build");
	});
});

/** The run kept its files, and its last lines name the run that ends the release. */
function endsWithKeptFiles(out: string) {
	expect(out).toContain("End the release with: finalize-build.sh --app");
	const kept = /--publish (\S+)/.exec(out)?.[1] ?? "";
	tool("scripts/05-detect-failures.sh", GATE_05);
	const again = finalize("--publish", kept);
	expect(again.status, again.out).toBe(0);
	expect(Object.keys(contents("public/stable"))).toContain(DELTA);
}

test.each([
	["gives no digest", `printf '%s null\\n' yen-9001.dmg; exit 0`],
	["gives no answer", 'echo "HTTP 502" >&2; exit 1'],
])("GitHub %s after the image upload: the run names the way out", (_, body) => {
	const gh = readFileSync(at("bin/gh"), "utf8");
	const view = '[ ! -d "$G/assets" ] || {';
	expect(gh).toContain(view);
	put(
		"bin/gh",
		gh.replace(
			view,
			`[ ! -f "$G/assets/yen-9001.dmg" ] || { ${body}; }; ${view}`,
		),
		0o755,
	);
	const r = finalize();
	expect(r.status).toBe(1);
	expect(contents("public/stable")).toEqual(before);
	put("bin/gh", gh, 0o755);
	endsWithKeptFiles(r.out);
});

test.each([
	["HUP", 129],
	["INT", 130],
	["TERM", 143],
])(
	"%s after GitHub stored the image: the run names the way out",
	(name, status) => {
		const gh = readFileSync(at("bin/gh"), "utf8");
		const stored = 'cp "$4" "$G/assets/" ;;';
		expect(gh).toContain(stored);
		// The first process of the run, whatever subshell called gh, holds the lock.
		const stop = `kill -${name} "$(cat '${at("tmp")}'/yen-finalize-build-*.lock/pid)"`;
		put(
			"bin/gh",
			gh.replace(
				stored,
				`cp "$4" "$G/assets/"; case "$4" in *.dmg) ${stop} ;; esac ;;`,
			),
			0o755,
		);
		const r = finalize();
		expect(r.status, r.out).toBe(status);
		expect(contents("public/stable")).toEqual(before);
		put("bin/gh", gh, 0o755);
		endsWithKeptFiles(r.out);
	},
);

describe("a stop while the live files are replaced", () => {
	/** `name` counts its calls for the live files and does `body` at call `n`. */
	const failsAt = (name: string, n: number, body: string) =>
		tool(
			`bin/${name}`,
			`case "$*" in
	*/stable\\ *|*/stable|*/stable.*/new/) echo x >> '${at("count")}'; [ "$(wc -l < '${at("count")}')" -eq ${n} ] && { ${body}; } ;;
esac
exec /bin/${name} "$@"`,
		);

	test.each([
		["cp", 1],
		["mv", 1],
		["mv", 2],
	])(
		"a failed %s, call %i, leaves the old set and says what is public",
		(name, n) => {
			failsAt(name, n, "echo 'disk full' >&2; exit 1");
			const r = finalize();
			expect(r.out).toContain("disk full");
			expect(r.status).toBe(1);
			expect(contents("public/stable")).toEqual(before);
			expect(r.out).toContain("v9.001 is already public");
			rmSync(at(`bin/${name}`));
			endsWithKeptFiles(r.out);
		},
	);

	// The 2 renames are safe from a signal, so the run goes on to its end.
	test.each([
		["cp", 1, "TERM", 143],
		["mv", 1, "TERM", 0],
		["mv", 2, "HUP", 0],
	])(
		"a signal at %s, call %i, leaves a whole set: %s",
		(name, n, signal, status) => {
			failsAt(name, n, `kill -${signal} $PPID; /bin/sleep 0.2`);
			const r = finalize();
			expect(r.status, r.out).toBe(status);
			const after = contents("public/stable");
			if (status === 0) expect(Object.keys(after)).toHaveLength(6);
			else expect(after).toEqual(before);
		},
	);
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
	// GitHub may hold an image whose upload reported an error.
	put("bin/gh", gh, 0o755);
	endsWithKeptFiles(r.out);
});

test("a release that nothing stops uploads each file and replaces the live set", () => {
	put("public/stable/YEN9000-8999.delta", "old\n");
	const r = finalize();
	expect(r.status, r.out).toBe(0);
	expect(r.out).toContain("Release packaged: v9.001");
	expect(calls()).toMatch(
		new RegExp(`^release create v9\\.001 .*--target ${commit}\\b`, "m"),
	);
	for (const name of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA])
		expect(calls()).toMatch(
			new RegExp(`^release upload v9\\.001 \\S+/${name} `, "m"),
		);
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
});
