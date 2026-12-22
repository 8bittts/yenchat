// The release that users get is the one that was rehearsed: `--publish` uploads
// the files of a `--no-upload` folder and makes none of them again, because a
// new signature or image has another digest than the one the rehearsal judged.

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
	chmodSync,
	cpSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
} from "node:fs";
import { dirname } from "node:path";
import {
	APP,
	at,
	calls,
	candidate,
	commit,
	contents,
	DELTA,
	digests,
	finalize,
	finalizeAlone,
	finalizeAloneWith,
	finalizeWith,
	GATE_05,
	makeRelease,
	OTHER,
	OUT,
	put,
	removeReleases,
	tool,
} from "./fixtures/finalizer-release";

setDefaultTimeout(120_000);
afterAll(removeReleases);

const GATE = "scripts/05-detect-failures.sh";
beforeEach(() => {
	makeRelease();
	const r = finalize("--no-upload", at(OUT));
	expect(r.status, r.out).toBe(0);
	tool(GATE, `echo "gate $*" >> '${at("calls")}'\n${GATE_05}`);
	put("calls", "");
	for (const name of ["sign_update", "generate_appcast"])
		tool(`tools/sparkle/bin/${name}`, `echo "${name}" >> '${at("calls")}'`);
});

/** `gh` that also does `body` when it uploads the file whose name ends so. */
function whenUploaded(end: string, body: string) {
	const gh = readFileSync(at("bin/gh"), "utf8");
	const stored = 'cp "$4" "$G/assets/" ;;';
	expect(gh).toContain(stored);
	put(
		"bin/gh",
		gh.replace(
			stored,
			`case "$4" in *${end}) ${body} ;; *) cp "$4" "$G/assets/" ;; esac ;;`,
		),
		0o755,
	);
}

/** The run fails for the reason, uploads nothing and leaves the live files. */
function refuses(reason: string, ...args: string[]) {
	const live = contents("public/stable");
	const r = finalize(...args);
	expect(r.out).toContain(reason);
	expect(r.status).toBe(1);
	expect(calls()).not.toMatch(/^release (create|upload)/m);
	expect(contents("public/stable")).toEqual(live);
}

describe("finalize-build.sh --publish", () => {
	test("uploads the files of the folder after the gate, and makes none", () => {
		const made = contents(OUT);
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
		const lines = calls().split("\n");
		const first = (start: string) =>
			lines.findIndex((line) => line.startsWith(start));
		expect(lines[first("gate ")]).toContain(`--commit ${commit}`);
		expect(lines[first("gate ")]).toContain("--release-dir ");
		expect(first("gate ")).toBeLessThan(first("release create"));
		expect(calls()).toContain(`--target ${commit}`);
		for (const name of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA])
			expect(calls()).toMatch(
				new RegExp(
					`^release upload v9\\.001 .*/${name.replaceAll(".", "\\.")} `,
					"m",
				),
			);
		expect(calls()).not.toMatch(/^(sign_update|generate_appcast)/m);
		expect(contents("public/stable")).toEqual(made);
		expect(contents(OUT)).toEqual(made);
		expect(r.out).toContain("RAN|finalize-build|uploaded=yes files=6 ");
		// The release is public by now, so a stalled answer must not hold the run.
		const probes = lines.filter((line) => line.startsWith("curl "));
		expect(probes.length).toBeGreaterThan(2);
		for (const probe of probes) expect(probe).toMatch(/--max-time \d/);
	});

	test("publishes nothing that the gate refuses", () => {
		tool(GATE, "echo 'the gate says no'; exit 1");
		refuses("the gate says no", "--publish", at(OUT));
	});

	test("accepts no unit that the gate skipped, except the git summary", () => {
		const receipt = "ran=7 skipped=0 declared=7";
		const skips = (n: number, ...units: string[]) => {
			const lines = units.map((u) => `echo "SKIP|${u}|no reason"\n`).join("");
			const counted = GATE_05.replace(
				receipt,
				`ran=${7 - n} skipped=${n} declared=7`,
			);
			tool(GATE, lines + counted);
		};
		skips(1, "security");
		refuses("gate 05 skipped", "--publish", at(OUT));
		skips(2, "git-state", "security");
		refuses("left no receipt", "--publish", at(OUT));
		skips(6);
		refuses("left no receipt", "--publish", at(OUT));
		skips(1, "git-state");
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
		expect(readFileSync(at("tmp/released-files.sha256"), "utf8")).toBe(
			digests("public/stable"),
		);
	});

	test("refuses the files of another version", () => {
		const version = readFileSync(at("public/stable/version.json"), "utf8");
		put("public/stable/version.json", version.replace("9.001", "9.002"));
		refuses("not of version 9.002", "--publish", at(OUT));
	});

	test("refuses a folder that is absent or without an image", () => {
		refuses("no folder", "--publish", at("absent"));
		refuses("holds no version.json", "--publish", at("home"));
	});

	test("needs the app and its commit, and gives both to the gate", () => {
		for (const args of [[], ["--commit", commit]]) {
			const r = finalizeAlone("--publish", at(OUT), ...args);
			expect(r.out).toContain("--publish needs --app and --commit");
			expect(r.status).toBe(1);
		}
		expect(calls()).toBe("");
	});

	test.each([
		["a stray file", "notes.txt"],
		["a hidden file", ".hidden"],
		["a delta that the feed does not name", "YEN9001-8000.delta"],
		["the image of another version", "yen-8000.dmg"],
	])("publishes no folder with %s", (_, name) => {
		put(`${OUT}/${name}`, "x\n");
		refuses(`${name} is no file of this release`, "--publish", at(OUT));
	});

	test("publishes no folder with a folder or a link in it", () => {
		mkdirSync(at(`${OUT}/more`));
		refuses("more is no file of this release", "--publish", at(OUT));
		rmSync(at(`${OUT}/more`), { recursive: true });
		renameSync(at(`${OUT}/version.sig`), at("../version.sig"));
		symlinkSync(at("../version.sig"), at(`${OUT}/version.sig`));
		refuses("version.sig is no file of this release", "--publish", at(OUT));
	});

	test("publishes no file that changed after the judge read it", () => {
		tool(GATE, `${GATE_05}\necho x >> "$d/yen-9001.dmg"`);
		refuses("not the ones that were judged", "--publish", at(OUT));
	});

	test.each([
		["prints nothing", ""],
		["reached no result", GATE_05.replace(/\n.*result=PASS"/, "")],
		["did not judge the feed", GATE_05.replace("feed_files=", "none=")],
	])("publishes nothing when the gate exits 0 and %s", (_, body) => {
		tool(GATE, body);
		refuses("left no receipt", "--publish", at(OUT));
	});

	test("keeps a file that joins the copy out of public/stable", () => {
		whenUploaded(
			".delta",
			'cp "$4" "$G/assets/"; echo x > "$(dirname "$4")/notes.txt"',
		);
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
		expect(contents("public/stable")).toEqual(contents(OUT));
		expect(r.out).toContain("uploaded=yes files=6 ");
	});

	test("stops when a file changes between 2 uploads", () => {
		whenUploaded(
			".dmg",
			'cp "$4" "$G/assets/"; echo x >> "$(dirname "$4")/version.json"',
		);
		const live = contents("public/stable");
		const r = finalize("--publish", at(OUT));
		expect(r.out).toContain("not the ones that were judged");
		expect(r.status).toBe(1);
		expect(calls().match(/^release upload/gm)).toHaveLength(1);
		expect(contents("public/stable")).toEqual(live);
	});

	test.each([
		["YEN_ALLOW_GATE_DOWNGRADE", "1"],
		["YEN_FINGERPRINT_GATE_MODE", "off"],
		["YEN_ARTIFACT_URL_SCAN_GATE_MODE", "report"],
		["YEN_DMG_LAYOUT_GATE_MODE", "off"],
		["YEN_DMG_LAYOUT_SKIP_FINDER_CHECK", "1"],
		["YEN_FINGERPRINT_ALLOWLIST_FILE", "/any=_GATE_MODE=enforce"],
		["YEN_ARTIFACT_URL_ALLOWLIST_FILE", "/any="],
		["YEN_FINGERPRINT_SCAN_JOBS", "1"],
		["YEN_UPSTREAM_OWNER", "x"],
		["_YEN_UPSTREAM_LOADED", "1"],
		["YEN_SIGNATURE_OPENSSL_BIN", "/usr/bin/true"],
		["SIGNATURE_OPENSSL_BIN_CACHE", "/usr/bin/true"],
		["YEN_A_NAME_THAT_NOBODY_KNOWS", "1"],
	])("does not start with %s=%s, in any route", (name, value) => {
		const live = contents("public/stable");
		for (const args of [[], ["--publish", at(OUT)]]) {
			const r = finalizeWith({ [name]: value }, ...args);
			expect(r.out).toContain(`${name}=${value} can weaken a gate`);
			expect(r.out).not.toContain("Release folder");
			expect(r.status).toBe(1);
			expect(calls()).toBe("");
			expect(contents("public/stable")).toEqual(live);
		}
	});

	test("starts in a pane of YEN, with each gate in its full mode", () => {
		const pane = Object.fromEntries(
			[
				"YEN_BIN_DIR",
				"YEN_RESOURCES_DIR",
				"YEN_SHELL_FEATURES",
				"YEN_SHELL_INTEGRATION_XDG_DIR",
				"YEN_SURFACE_ID",
				"YEN_VERSION",
				"YEN_WELCOME_SHOWN",
				"YEN_IDE_LAST_STATUS",
				"YEN_IDE_LAST_COMMAND",
				"YEN_QUICK_TERMINAL",
				"YEN_PERSISTENT_SESSION",
				"YEN_PERSISTENT_SESSION_ZMX",
			].map((name) => [name, "1"]),
		);
		const full = {
			...pane,
			YEN_FINGERPRINT_GATE_MODE: "enforce",
			YEN_DMG_LAYOUT_GATE_MODE: "",
		};
		const r = finalizeWith(full, "--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
	});

	test("creates no release without a version", () => {
		put("scripts/lib/finalize-build-phases/01-publish.sh", "return 0\n");
		refuses("is no release version", "--publish", at(OUT));
	});

	test("does not run with --no-upload", () => {
		refuses(
			"--publish and --no-upload",
			"--publish",
			at(OUT),
			"--no-upload",
			at("other"),
		);
	});
});

describe("a version that GitHub holds already", () => {
	const again = () => finalize("--publish", at(OUT));
	const uploads = () => calls().match(/^release upload/gm)?.length ?? 0;

	test("with the same files gets no upload, and the checkout gets the set", () => {
		expect(again().status).toBe(0);
		put("calls", "");
		put("public/stable/appcast.xml", "old\n");
		const r = again();
		expect(r.status, r.out).toBe(0);
		expect(calls()).not.toMatch(/^release (create|upload)/m);
		expect(contents("public/stable")).toEqual(contents(OUT));
	});

	test("gets the files it lacks and no other", () => {
		expect(again().status).toBe(0);
		rmSync(at(`github/assets/${DELTA}`));
		put("calls", "");
		expect(again().status).toBe(0);
		expect(uploads()).toBe(1);
		expect(calls()).not.toContain("--clobber");
	});

	test("with another image is refused, on the same commit too", () => {
		put("github/tag", `${commit}\n`);
		put("github/assets/yen-9001.dmg", "another image\n");
		refuses("already holds another yen-9001.dmg", "--publish", at(OUT));
		// Signed again, the image is another one, so the run stops before it signs.
		put("calls", "");
		const r = finalize();
		expect(r.out).toContain("already holds another yen-9001.dmg");
		expect(r.out).not.toContain("Computing checksum");
		expect(uploads()).toBe(0);
	});

	test("on another commit is refused, with a release or a tag alone", () => {
		put("github/tag", `${"1".repeat(40)}\n`);
		refuses("the tag v9.001 is on commit 1111111", "--publish", at(OUT));
		mkdirSync(at("github/assets"));
		refuses("the tag v9.001 is on commit 1111111", "--publish", at(OUT));
	});

	test("without a tag is refused", () => {
		mkdirSync(at("github/assets"), { recursive: true });
		refuses("a release v9.001 without a tag", "--publish", at(OUT));
	});
});

describe("what GitHub holds after the last upload", () => {
	/** The run fails, says no upload is done and leaves the live files. */
	function fails(reason: string) {
		const live = contents("public/stable");
		const r = finalize("--publish", at(OUT));
		expect(r.out).toContain(reason);
		expect(r.out).not.toContain("uploaded=yes");
		expect(r.status).toBe(1);
		expect(contents("public/stable")).toEqual(live);
		return r.out;
	}

	test("must be the judged image, checksum and deltas", () => {
		for (const end of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA]) {
			rmSync(at("github"), { recursive: true, force: true });
			whenUploaded(end, 'tr a-z A-Z < "$4" > "$G/assets/$(basename "$4")"');
			const out = fails(`holds another ${end}`);
			expect(out).toContain("gh release delete-asset v9.001");
			whenRestored();
		}
	});

	test("must hold the image and its checksum", () => {
		whenUploaded("yen-9001.dmg", ":");
		expect(fails("holds no yen-9001.dmg after")).not.toContain(
			"is already public",
		);
		whenRestored();
		rmSync(at("github"), { recursive: true });
		whenUploaded(
			DELTA,
			'cp "$4" "$G/assets/"; rm "$G/assets/yen-9001.dmg.sha256"',
		);
		fails("holds no yen-9001.dmg.sha256 after");
	});

	test("is not deleted on the word of a run that saw no digest", () => {
		put("bin/gh", gh.replace("%s sha256:%s", "%s null"), 0o755);
		const out = fails("GitHub gives no digest of yen-9001.dmg");
		expect(out).not.toContain("delete-asset");
	});

	test("must have its tag on the built commit", () => {
		const gh = readFileSync(at("bin/gh"), "utf8");
		put(
			"bin/gh",
			gh.replace(
				`echo '${commit}' > "$G/tag"`,
				`echo ${"1".repeat(40)} > "$G/tag"`,
			),
			0o755,
		);
		fails("the tag v9.001 is on commit 1111111");
	});

	test("may lack a delta, and the run says so", () => {
		whenUploaded(DELTA, ":");
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain(`WARNING: GitHub holds no ${DELTA}`);
		expect(r.out).not.toContain(`Uploaded: ${DELTA}`);
	});

	/** The `gh` of the fixture again. */
	let gh = "";
	beforeEach(() => {
		gh = readFileSync(at("bin/gh"), "utf8");
	});
	const whenRestored = () => put("bin/gh", gh, 0o755);
});

/** The commit before the pack's; it holds an older version. */
const older = () =>
	spawnSync("git", ["-C", at("."), "rev-parse", "HEAD~1"], {
		encoding: "utf8",
	}).stdout.trim();

describe("the version of the candidate pack", () => {
	const PACK = "rebuild/build/candidate/pack.json";
	beforeEach(candidate);

	test("is not published by a run that makes its files", () => {
		for (const args of [[], ["--app", at(APP), "--commit", commit]]) {
			const live = contents("public/stable");
			// Without --app the run takes the host build.
			cpSync(at(APP), at("host/dd/Build/Products/ReleaseLocal/YEN.app"), {
				recursive: true,
			});
			const r = finalizeAloneWith({ YEN_HOST_WORK: at("host") }, ...args);
			expect(r.out).toContain("v9.001 is the candidate");
			expect(r.out).toContain("--no-upload <folder>");
			expect(r.out).toContain("--publish <folder>");
			expect(r.out).not.toContain("Computing checksum");
			expect(r.status).toBe(1);
			expect(calls()).not.toMatch(/^(release|sign_update)/m);
			expect(contents("public/stable")).toEqual(live);
		}
	});

	test("has its files made of the pack's app alone", () => {
		const host = "host/dd/Build/Products/ReleaseLocal/YEN.app";
		cpSync(at(APP), at(host), { recursive: true });
		put(`${host}/${OTHER}`, "x\n");
		const env = { YEN_HOST_WORK: at("host") };
		const r = finalizeAloneWith(env, "--no-upload", at("../made"));
		expect(r.out).toContain(`needs --app <YEN.app of the pack> --commit`);
		expect(r.out).not.toContain("Computing checksum");
		expect(r.status).toBe(1);
	});

	test("is not published with another commit than the pack's", () => {
		const args = ["--app", at(APP), "--commit", older(), "--publish", at(OUT)];
		const r = finalizeAlone(...args);
		expect(r.out).toContain(`--commit ${commit}`);
		expect(r.status).toBe(1);
		expect(calls()).not.toMatch(/^release (create|upload)/m);
	});

	test.each([
		["app that --app names", APP],
		["app in the image", "volume/YEN/YEN.app"],
	])("is not published when the %s is not the pack's", (_, app) => {
		put(`${app}/${OTHER}`, "x\n");
		refuses(`${OTHER}: not in the tested app`, "--publish", at(OUT));
	});

	test.each([
		"A/YEN.app/Contents/Info.plist",
		".background/YEN.app/Contents/Info.plist",
		"notes.txt",
	])("is not published with %s in the image", (path) => {
		put(`volume/YEN/${path}`, "x\n");
		refuses(
			"holds other files than 04-dmg.sh puts there",
			"--publish",
			at(OUT),
		);
	});

	test("is not published with an image whose app is a link", () => {
		renameSync(at("volume/YEN/YEN.app"), at("volume/another.app"));
		symlinkSync(at("volume/another.app"), at("volume/YEN/YEN.app"));
		refuses(
			"holds other files than 04-dmg.sh puts there",
			"--publish",
			at(OUT),
		);
	});

	test("is not published when nothing compared the app", () => {
		put("scripts/rebuild/09-signed-candidate.ts", "");
		refuses("is not the app of the pack", "--publish", at(OUT));
	});

	test("needs the rehearsals at the host build path too", () => {
		put("scripts/rebuild/125-guest-rehearsal.ts", "process.exit(1);\n");
		const host = "host/dd/Build/Products/ReleaseLocal/YEN.app";
		cpSync(at(APP), at(host), { recursive: true });
		const r = finalizeAloneWith(
			{ YEN_HOST_WORK: at("host") },
			"--app",
			at(host),
			"--commit",
			commit,
			"--publish",
			at(OUT),
		);
		expect(r.out).toContain("no guest rehearsal");
		expect(r.status).toBe(1);
		expect(calls()).not.toMatch(/^release (create|upload)/m);
	});

	test("is published with its rehearsals", () => {
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
	});

	test("stays unknown without a record, which stops each kind of run", () => {
		rmSync(at(PACK));
		const reason = "does not say which version is the candidate";
		refuses(reason, "--publish", at(OUT));
		symlinkSync("nothing", at(PACK));
		refuses(reason, "--publish", at(OUT));
		rmSync(at(PACK));
		chmodSync(dirname(at(PACK)), 0o000);
		refuses(reason, "--publish", at(OUT));
		chmodSync(dirname(at(PACK)), 0o755);
		const host = "host/dd/Build/Products/ReleaseLocal/YEN.app";
		cpSync(at(APP), at(host), { recursive: true });
		for (const args of [[], ["--no-upload", at("../made")]]) {
			const r = finalizeAloneWith({ YEN_HOST_WORK: at("host") }, ...args);
			expect(r.out).toContain(reason);
			expect(r.status).toBe(1);
			expect(calls()).not.toMatch(/^(release|sign_update)/m);
		}
	});

	test.each(['"9.1"', '"9.0010"', '"v9.001"', '"9.001 "', "9", '""'])(
		"stays unknown when the pack's commit writes the version as %s",
		(version) => {
			const git = (...args: string[]) =>
				spawnSync("git", ["-C", at("."), ...args], {
					encoding: "utf8",
				}).stdout.trim();
			const live = readFileSync(at("public/stable/version.json"), "utf8");
			put("public/stable/version.json", `{ "version": ${version} }\n`);
			git("commit", "-qam", "another form");
			put("public/stable/version.json", live);
			const record = JSON.parse(readFileSync(at(PACK), "utf8"));
			put(
				PACK,
				JSON.stringify({ ...record, commit: git("rev-parse", "HEAD") }),
			);
			refuses(
				"does not say which version is the candidate",
				"--publish",
				at(OUT),
			);
		},
	);

	test.each([
		["unreadable", "{"],
		["without a commit", "{}"],
		["of an unknown commit", JSON.stringify({ commit: "1".repeat(40) })],
	])(
		"stays unknown with a record that is %s, which stops the run",
		(_, text) => {
			put(PACK, text);
			refuses(
				"does not say which version is the candidate",
				"--publish",
				at(OUT),
			);
		},
	);
});

describe("the guest rehearsals", () => {
	beforeEach(candidate);
	const RECORDS = "scripts/rebuild/125-guest-rehearsal.ts";

	test.each([
		["absent", "console.error('no record'); process.exit(1);"],
		[
			"of another image",
			`console.log("RAN|guest-rehearsal|runs=5 archive=${"1".repeat(64)} findings=0");`,
		],
		["not checked at all", ""],
	])("a candidate whose records are %s is not published", (_, body) => {
		put(RECORDS, `${body}\n`);
		refuses("no guest rehearsal", "--publish", at(OUT));
	});

	test("an ordinary release, of another version than the pack's, needs none", () => {
		put(RECORDS, "process.exit(1);\n");
		const pack = "rebuild/build/candidate/pack.json";
		put(pack, JSON.stringify({ commit: older() }));
		const r = finalize("--publish", at(OUT));
		expect(r.status, r.out).toBe(0);
	});
});
