import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { canonicalJson, sha256 } from "../scripts/lib/rebuild-data";
import {
	PACK_RECORD,
	readBuild,
} from "../scripts/rebuild/lib/candidate-builds";
import { RECORD_PATH } from "../scripts/rebuild/lib/candidate-gates";
import { CANDIDATE_AUDIT } from "../scripts/rebuild/lib/candidate-root-audit";
import {
	packTar,
	unpackApp,
} from "../scripts/rebuild/lib/candidate-root-build";
import { readBundle } from "../scripts/rebuild/lib/code-signatures";
import { builtFromTar } from "../scripts/rebuild/lib/guest-built";
import {
	readPins,
	releasePins,
} from "../scripts/rebuild/lib/guest-survival-check";
import { recordTree } from "../scripts/rebuild/lib/record-tree";
import {
	derivationFindings,
	identityFindings,
	publicItem,
	SIGNED_RECEIPT,
	type SignedReceipt,
	signedCandidate,
} from "../scripts/rebuild/lib/signed-candidate";
import {
	checkFindings,
	privateFindings,
	RELEASE_SIGNATURES,
	rehearsalFindings,
	releaseItems,
	signingPolicy,
} from "../scripts/rebuild/lib/signed-candidate-check";
import {
	codesignWrapper,
	parseCalls,
	phaseParts,
	REPLACED,
	SERVICES_PHASE,
	SIGN_PHASE,
	SIGNING_CONSTANTS,
	signFunction,
	signingProgram,
} from "../scripts/rebuild/lib/signed-candidate-phase";
import {
	certificatesNamed,
	contentsOf,
	inSandbox,
	isHfs,
	probeSandbox,
	releaseIdentity,
	type Stage,
	secureTimestamps,
	verifies,
	verifyArchive,
	withoutIdentity,
	writeTools,
} from "../scripts/rebuild/lib/signed-candidate-run";
import { pinOf, putPins, standIn, standInCopy } from "./fixtures/signed-copy";

// The copy of the candidate that the release identity signs for the guest runs
// (`_docs/16-rebuild.md` → Candidate root → Signed copy). No test uses a
// certificate: a fixture app is signed ad hoc, and the receipt rules are judged
// on a stand-in whose signed digests are invented.

// Signing a fixture app and one disk image take seconds on a busy Mac.
setDefaultTimeout(90_000);

const ROOT = join(import.meta.dir, "..");
const temp = realpathSync(mkdtempSync(join(tmpdir(), "yen-253-")));
afterAll(() => rmSync(temp, { recursive: true, force: true }));
const read = (path: string) => readFileSync(join(ROOT, path), "utf8");
let count = 0;
const fresh = (name: string) => {
	const dir = join(temp, `${name}-${count++}`);
	mkdirSync(dir);
	return dir;
};

// ------------------------------------------------------------ the phase's code

/** A checkout that holds the signing files, with an edit to one of them. */
function checkout(path: string, edit: (text: string) => string): string {
	const root = fresh("root");
	for (const p of [SIGN_PHASE, SERVICES_PHASE, SIGNING_CONSTANTS]) {
		mkdirSync(dirname(join(root, p)), { recursive: true });
		writeFileSync(join(root, p), p === path ? edit(read(p)) : read(p));
	}
	return root;
}

describe("the tool signs with the release's own code", () => {
	test("the two parts are the whole phase after its archive and strip block", () => {
		const text = read(SIGN_PHASE);
		const { sign, judge } = phaseParts(text);
		expect(text.endsWith(`${sign}\n${judge}`)).toBe(true);
		const head = text.slice(0, -`${sign}\n${judge}`.length);
		const left = head
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l && !l.startsWith("#"));
		expect(left).toEqual(REPLACED);
	});
	test("a new command in the block the tool replaces stops it", () => {
		const changed = read(SIGN_PHASE).replace(
			'echo "  Archiving',
			'remove_something "$BUILD_PATH"\necho "  Archiving',
		);
		expect(() => phaseParts(changed)).toThrow("the signed copy would miss");
	});
	test("a phase without the lines the tool cuts at stops it", () => {
		expect(() =>
			phaseParts(read(SIGN_PHASE).replace("# Verify Sparkle helper", "# x")),
		).toThrow('0 lines read "# Verify Sparkle helper entitlements"');
	});
	test("sign_with_retry differs from the release's only in the timestamp", () => {
		const body = signFunction(read(SERVICES_PHASE));
		expect(body.match(/--timestamp=none /g)).toHaveLength(2);
		expect(read(SERVICES_PHASE)).toContain(
			body.replaceAll("--timestamp=none ", "--timestamp "),
		);
	});
	test("a codesign call of the release without --timestamp stops it", () => {
		expect(() =>
			signFunction(
				read(SERVICES_PHASE).replace(
					"runtime --timestamp --sign",
					"runtime --sign",
				),
			),
		).toThrow("2 codesign calls and 1 with --timestamp");
	});

	const ANCHOR = "# Sign the main app with entitlements";
	const refused: [string, string][] = [
		[
			'codesign --force --timestamp --sign - "$BUILD_PATH"',
			"a secure timestamp",
		],
		[
			'codesign --force --timestamp=http://t.invalid "$BUILD_PATH"',
			"a secure timestamp",
		],
		['xcrun notarytool submit "$BUILD_PATH"', "notarytool"],
		['xcrun stapler staple "$BUILD_PATH"', "stapler"],
		['spctl -a -t exec "$BUILD_PATH"', "spctl"],
		['xcrun altool --upload-app "$BUILD_PATH"', "altool"],
		[
			'codesign --verify --check-notarization "$BUILD_PATH"',
			"a notarization check",
		],
		["curl https://x.invalid", "a network tool"],
		['/usr/bin/codesign --sign - "$BUILD_PATH"', "codesign by its path"],
		['archive_symbols "$BUILD_PATH" a b', "the symbol archive"],
	];
	for (const [line, name] of refused)
		test(`a phase that holds ${name} stops it: ${line.split(" ").slice(0, 3).join(" ")}`, () => {
			const root = checkout(SIGN_PHASE, (t) =>
				t.replace(ANCHOR, `${line}\n${ANCHOR}`),
			);
			expect(() => signingProgram(root, "sign", "release")).toThrow(
				`the signing program holds ${name}`,
			);
		});
	test("only a rehearsal replaces the release identity", () => {
		const line = '\nSIGNING_IDENTITY="-"\n';
		expect(signingProgram(ROOT, "sign", "ad-hoc")).toContain(line);
		expect(signingProgram(ROOT, "sign", "release")).not.toContain(line);
	});
});

// ------------------------------------------------------------- a fixture app

const plist = (id: string, name: string) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${name}</string><key>CFBundleIdentifier</key><string>${id}</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>\n`;

const SPARKLE = "Contents/Frameworks/Sparkle.framework";

/** An app with the code items of the candidate's kinds; each Mach-O file is a copy of a system tool. */
function fixtureApp(dir: string, extra: string[] = []): string {
	const app = join(dir, "YEN.app");
	const put = (path: string, text: string | null) => {
		mkdirSync(dirname(join(app, path)), { recursive: true });
		if (text === null) copyFileSync("/usr/bin/true", join(app, path));
		else writeFileSync(join(app, path), text);
	};
	const bundle = (path: string, id: string, name: string) => {
		put(`${path}/Contents/Info.plist`, plist(id, name));
		put(`${path}/Contents/MacOS/${name}`, null);
	};
	put("Contents/Info.plist", plist("com.example.copy", "yen"));
	chmodSync(join(app, "Contents/Info.plist"), 0o644);
	put("Contents/MacOS/yen", null);
	put("Contents/Resources/bin/zmx", null);
	put("Contents/Resources/bin/yazi", null);
	put("Contents/Resources/bin/yen", "#!/bin/sh\n");
	const b = `${SPARKLE}/Versions/B`;
	bundle(
		`${b}/XPCServices/Installer.xpc`,
		"com.example.installer",
		"Installer",
	);
	bundle(`${b}/Updater.app`, "com.example.updater", "Updater");
	put(`${b}/Autoupdate`, null);
	put(`${b}/Sparkle`, null);
	put(`${b}/Resources/Info.plist`, plist("com.example.sparkle", "Sparkle"));
	symlinkSync("B", join(app, SPARKLE, "Versions/Current"));
	for (const n of [
		"Sparkle",
		"Resources",
		"Autoupdate",
		"Updater.app",
		"XPCServices",
	])
		symlinkSync(`Versions/Current/${n}`, join(app, SPARKLE, n));
	for (const path of extra) put(path, "x");
	return app;
}

/** The order of 03-sign.sh: the tools by name, Sparkle from the inside out, the app. */
const ORDER = [
	"Contents/Resources/bin/yazi",
	"Contents/Resources/bin/zmx",
	`${SPARKLE}/Versions/B/XPCServices/Installer.xpc`,
	`${SPARKLE}/Versions/B/Autoupdate`,
	`${SPARKLE}/Versions/B/Updater.app`,
	SPARKLE,
	"",
];

function stageOf(name: string, seconds?: number): Stage {
	const dir = fresh(name);
	const stage: Stage = {
		root: ROOT,
		scratch: join(dir, "scratch"),
		tools: join(dir, "tools"),
		signer: "ad-hoc",
	};
	writeTools(stage, seconds);
	return stage;
}
const signPart = (stage: Stage, app: string) =>
	inSandbox(stage, [
		"/bin/bash",
		"-c",
		signingProgram(ROOT, "sign", "ad-hoc"),
		"signed-copy",
		ROOT,
		app,
	]);
const callsOf = (stage: Stage) =>
	parseCalls(readFileSync(join(stage.scratch, "calls.log"), "utf8"));

describe("a fixture app signed ad hoc in the sandbox", () => {
	const stage = stageOf("signed");
	const app = fixtureApp(stage.scratch, ["Contents/Resources/Nymphéas"]);
	const before = contentsOf(app);
	const r = signPart(stage, app);

	test("the phase's order, entitlements, hardened runtime and no timestamp", () => {
		expect(r.status, r.out).toBe(0);
		const signed = callsOf(stage).filter((c) => c.signs);
		expect(signed.map((c) => relative(app, c.target))).toEqual(ORDER);
		for (const c of signed) {
			const entitled = c.target === app;
			expect(c.args).toEqual([
				"--force",
				"--options",
				"runtime",
				"--timestamp=none",
				"--sign",
				"<identity>",
				...(entitled
					? [
							"--entitlements",
							join(ROOT, "yen-app/inherited/macos/YEN.entitlements"),
						]
					: []),
				c.target,
			]);
		}
	});
	test("each item has the runtime flag, and the app alone 1.313's entitlements", () => {
		const release = releaseItems(ROOT)[0];
		const items = readBundle(app, ORDER);
		expect(new Set(items.map((i) => i.flags))).toEqual(
			new Set(["adhoc,runtime"]),
		);
		for (const i of items)
			expect(i.entitlements).toEqual(
				i.path === "" ? (release?.entitlements ?? {}) : {},
			);
		expect(secureTimestamps(app, ORDER)).toBe(0);
	});
	test("the archive keeps the signature unpacked, on an HFS+ image and copied from it", () => {
		const work = fresh("archive");
		const tar = join(work, "copy.tar");
		packTar(tar, dirname(app), ["YEN.app"]);
		let calls = 0;
		const want = contentsOf(app);
		expect(want.modes_sha256).not.toBe(before.modes_sha256);
		expect(
			verifyArchive(tar, work, want, () => {
				calls++;
				expect(existsSync(join(work, "mount/YEN.app"))).toBe(true);
			}),
		).toEqual({ unpacked: true, hfs_image: true, copied_from_image: true });
		expect(calls).toBe(1);
		expect(existsSync(join(work, "mount/YEN.app"))).toBe(false);
	});
	test("an archive of another bundle or with another mode is refused", () => {
		const work = fresh("other");
		const copy = join(work, "src/YEN.app");
		cpSync(app, copy, { recursive: true, verbatimSymlinks: true });
		const want = contentsOf(app);
		chmodSync(join(copy, "Contents/Info.plist"), 0o600);
		expect(contentsOf(copy).modes_sha256).not.toBe(want.modes_sha256);
		const tar = join(work, "copy.tar");
		packTar(tar, dirname(copy), ["YEN.app"]);
		expect(() => verifyArchive(tar, work, want, () => undefined)).toThrow(
			"the archive does not hold the signed bundle",
		);
	});
	test("a changed file is an invalid signature", () => {
		expect(verifies(app)).toBe(true);
		const broken = join(fresh("broken"), "YEN.app");
		cpSync(app, broken, { recursive: true, verbatimSymlinks: true });
		writeFileSync(join(broken, "Contents/Resources/bin/yen"), "#!/bin/zsh\n");
		expect(verifies(broken)).toBe(false);
	});
	test("an archive that holds more than the app is refused", () => {
		const work = fresh("more");
		mkdirSync(join(work, "src/YEN.app"), { recursive: true });
		writeFileSync(join(work, "src/other"), "x");
		const tar = join(work, "more.tar");
		spawnSync("/usr/bin/tar", ["-cf", tar, "-C", join(work, "src"), "."]);
		expect(() => unpackApp(tar, join(work, "out"))).toThrow(
			"the archive holds more than YEN.app",
		);
	});
});

test("a composed path name stops the phase before the first signature", () => {
	const stage = stageOf("composed");
	const app = fixtureApp(stage.scratch, ["Contents/Resources/Nymphéas"]);
	const r = signPart(stage, app);
	expect(r.status).toBe(1);
	expect(r.out).toContain("ERROR: The app is not ready to sign (path names)");
	expect(existsSync(join(stage.scratch, "calls.log"))).toBe(false);
});

test("a plug-in, which no release ships, stops the phase", () => {
	const stage = stageOf("plug-in");
	const app = fixtureApp(stage.scratch);
	const plugin = join(app, "Contents/PlugIns/Extra.plugin/Contents");
	mkdirSync(join(plugin, "MacOS"), { recursive: true });
	writeFileSync(join(plugin, "Info.plist"), plist("com.example.extra", "x"));
	writeFileSync(join(plugin, "MacOS/x"), "#!/bin/sh\n", { mode: 0o755 });
	const r = signPart(stage, app);
	expect(r.out).toContain("ERROR: Failed to sign main app bundle");
	expect(r.status).toBe(1);
});

test("an HFS+ volume is recognized by its own mount point", () => {
	const table = "/dev/disk9s1 on /a/mount (hfs, local)\n/dev/d on /b (apfs)\n";
	expect(isHfs(table, "/a/mount")).toBe(true);
	expect(isHfs(table, "/b")).toBe(false);
	expect(isHfs(table, "/mount")).toBe(false);
});

// ---------------------------------------------------- the wrapper and sandbox

describe("the codesign wrapper", () => {
	const dir = fresh("wrapper");
	const log = join(dir, "log");
	const run = (args: string[], text = codesignWrapper(log, 20)) => {
		const path = join(dir, "codesign");
		writeFileSync(path, text);
		chmodSync(path, 0o755);
		rmSync(log, { force: true });
		const r = spawnSync(path, args, { encoding: "utf8" });
		return { status: r.status, err: r.stderr, out: r.stdout };
	};
	const target = join(dir, "true");
	copyFileSync("/usr/bin/true", target);

	for (const option of [
		"--timestamp",
		"--timestamp=http://t.invalid",
		"--check-notarization",
		"--sign=x",
		"-sx",
	])
		test(`refuses ${option} before codesign runs`, () => {
			const r = run(["--force", option, "--sign", "-", target]);
			expect(r.status).toBe(64);
			expect(existsSync(log)).toBe(false);
			// sign_with_retry tries 40 times when the message says "timestamp".
			expect(r.err).not.toContain("timestamp");
		});
	test("refuses a signature that does not say --timestamp=none", () => {
		const r = run(["--force", "--sign", "-", target]);
		expect(r.status).toBe(64);
		expect(r.err).not.toContain("timestamp");
	});
	test("logs a call without the identity", () => {
		const r = run([
			"--force",
			"--timestamp=none",
			"--sign",
			"Some One",
			target,
		]);
		expect(r.status).not.toBe(0);
		const text = readFileSync(log, "utf8");
		expect(text).not.toContain("Some One");
		expect(parseCalls(text)).toEqual([
			{
				args: ["--force", "--timestamp=none", "--sign", "<identity>", target],
				target,
				signs: true,
			},
		]);
	});
	test("ends a call that waits, and the message starts no retry", () => {
		const waits = codesignWrapper(log, 1).replaceAll(
			"/usr/bin/codesign",
			"/bin/sleep",
		);
		// The program would end by itself after 4 seconds, with status 0.
		const r = run(["4"], waits);
		expect(r.status).toBe(142);
		expect(r.err).toContain("codesign did not answer in 1 seconds");
		expect(r.err).not.toContain("timestamp");
	});
	test("reads an ad hoc signature as a team's only in a rehearsal's last checks", () => {
		run(["--force", "--timestamp=none", "--sign", "-", target]);
		expect(run(["-dvv", target]).err).toContain("Signature=adhoc");
		const shown = run(["-dvv", target], codesignWrapper(log, 20, "ABCDE12345"));
		expect(shown.status).toBe(0);
		expect(shown.out).toContain("TeamIdentifier=ABCDE12345");
		expect(shown.out).not.toContain("Signature=adhoc");
	});
	test("a run with the release identity has no such wrapper", () => {
		const base = fresh("release-tools");
		const stage: Stage = {
			root: ROOT,
			scratch: join(base, "scratch"),
			tools: join(base, "tools"),
			signer: "release",
		};
		writeTools(stage);
		expect(existsSync(`${stage.tools}-rehearsal`)).toBe(false);
		expect(readFileSync(join(stage.tools, "codesign"), "utf8")).not.toContain(
			"TeamIdentifier",
		);
	});
});

describe("the sandbox", () => {
	const stage = stageOf("sandbox");
	test("refuses a connection, a tool that asks Apple and a write outside", async () => {
		expect(await probeSandbox(stage)).toEqual({
			network_refused: true,
			apple_tools_refused: true,
			write_refused: true,
		});
	});
	const script = (path: string) => {
		writeFileSync(path, "#!/bin/bash\necho ran\n");
		chmodSync(path, 0o755);
		return path;
	};
	for (const name of ["notarytool", "stapler", "altool", "spctl", "curl"])
		test(`executes no ${name}`, () => {
			const dir = fresh("tool");
			const other = inSandbox(stage, [script(join(dir, "other"))]);
			expect([other.status, other.last]).toEqual([0, "ran"]);
			const r = inSandbox(stage, [script(join(dir, name))]);
			expect(r.status).not.toBe(0);
			expect(r.out).toContain("Operation not permitted");
		});
	test("executes no file of the scratch folder, where the app lies", () => {
		const r = inSandbox(stage, [script(join(stage.scratch, "tool"))]);
		expect(r.status).not.toBe(0);
		expect(r.out).toContain("Operation not permitted");
	});
	test("keeps every temporary file in the scratch folder", () => {
		const r = inSandbox(stage, [
			"/bin/bash",
			"-c",
			'mktemp; mktemp -t yen-gate-x; mktemp "$TMPDIR/a.XXXX"; /usr/bin/mktemp -t yen-gate-x',
		]);
		const made = r.out.split("\n").filter((l) => l.startsWith("/"));
		expect(made).toHaveLength(3);
		for (const path of made)
			expect(path.startsWith(`${stage.scratch}/tmp/`)).toBe(true);
		expect(r.out).toContain("Operation not permitted");
	});
});

describe("the release identity stays in memory", () => {
	const name = "Developer ID Application: Example Corp (ABCDE12345)";
	const line = (n: number, hash: string, id = name) =>
		`  ${n}) ${hash.repeat(40)} "${id}"\n`;
	test("one certificate counts once, however often it is listed", () => {
		expect(certificatesNamed(line(1, "A") + line(2, "A"), name)).toBe(1);
		expect(certificatesNamed(line(1, "A") + line(2, "B"), name)).toBe(2);
		expect(certificatesNamed(line(1, "A", `${name} x`), name)).toBe(0);
		expect(certificatesNamed("     0 valid identities found\n", name)).toBe(0);
	});
	test("a message holds neither the identity nor the team", () => {
		const release = { identity: name, team: "ABCDE12345" };
		const text = `${name}: no identity found\nAuthority=Other\nTeamIdentifier=Z\nABCDE12345`;
		expect(withoutIdentity(text, release)).toBe(
			"<identity>: no identity found\nAuthority=<private>\nTeamIdentifier=<private>\n<team>",
		);
	});
});

// ---------------------------------------------------------------- the receipt

type Edit = (r: SignedReceipt) => void;
const edited = (edit: Edit): SignedReceipt => {
	const r = JSON.parse(canonicalJson(standIn(ROOT))) as SignedReceipt;
	edit(r);
	return r;
};
const NOW = standIn(ROOT).source.host_inputs;
const judge = (edit: Edit) =>
	checkFindings(ROOT, canonicalJson(edited(edit)), NOW);
const must = <T>(v: T | undefined): T => {
	if (v === undefined) throw new Error("the fixture lacks it");
	return v;
};
const change = (r: SignedReceipt, path: string) =>
	must(r.changed.find((c) => c.path === path));
const item = (r: SignedReceipt, path: string) =>
	must(r.items.find((i) => i.path === path));
const D = "d".repeat(64);
const TOOL = "Contents/Resources/bin/yazi";
const YEN = "Contents/MacOS/yen";
const RECORD = "Contents/_CodeSignature/CodeResources";
const OUTSIDE = "a path outside the changed files differs";
const NO_STRIP = `${YEN}: not the release's strip of the built file`;

describe("a receipt stands only when each of its facts does", () => {
	test("the stand-in has no finding", () => {
		expect(judge(() => undefined)).toEqual([]);
	});

	const source: [string, Edit, string[]][] = [
		[
			"tar",
			(r) => (r.archive.tar_sha256 = r.source.tar_sha256),
			["the copy's archive has no digest of its own"],
		],
		[
			"no tar digest",
			(r) => (r.archive.tar_sha256 = ""),
			["the copy's archive has no digest of its own"],
		],
		[
			"source manifest",
			(r) => (r.source.manifest_sha256 = D),
			["made of another archive"],
		],
		[
			"source commit",
			(r) => (r.source.commit = "0"),
			["made of another archive"],
		],
		[
			"source inputs",
			(r) => (r.source.host_inputs.files += 1),
			["made of another archive"],
		],
		["manifest", (r) => (r.archive.manifest_sha256 = D), [OUTSIDE]],
		[
			"evidence",
			(r) => ((r as { evidence: string }).evidence = "source-inspected"),
			["the receipt is not of an executed run"],
		],
	];
	const files: [string, Edit, string[]][] = [
		["a changed size", (r) => (change(r, TOOL).size += 1), [OUTSIDE]],
		["a changed digest", (r) => (change(r, RECORD).sha256 = D), [OUTSIDE]],
		[
			"a file that differs without its signature",
			(r) => (change(r, TOOL).unsigned_masked_sha256 = D),
			[`${TOOL}: differs without its signature`],
		],
		[
			"a file with no digest without its signature",
			(r) => (change(r, TOOL).unsigned_masked_sha256 = undefined),
			[`${TOOL}: differs without its signature`],
		],
		[
			"a Mach-O file called a signature record",
			(r) => (change(r, TOOL).kind = "signature"),
			[`${TOOL}: a changed file of no admitted kind`],
		],
		[
			"a file listed twice",
			(r) => r.changed.push({ ...change(r, TOOL) }),
			[`${TOOL}: listed twice`],
		],
		[
			"a tool that kept its signature",
			(r) => (r.changed = r.changed.filter((c) => c.path !== TOOL)),
			[OUTSIDE, `${TOOL}: not signed again`],
		],
		[
			"a changed resource",
			(r) =>
				r.changed.push({
					path: "Contents/Info.plist",
					kind: "signature",
					size: 1,
					sha256: D,
				}),
			[OUTSIDE, "Contents/Info.plist: a changed file of no admitted kind"],
		],
		["a file mode", (r) => (r.modes.archive = D), ["a file mode changed"]],
	];
	const strip = (r: SignedReceipt) => must(r.strip.find((s) => s.path === YEN));
	const strips: [string, Edit, string[]][] = [
		["another built file", (r) => (strip(r).before.sha256 = D), [NO_STRIP]],
		["another UUID", (r) => (strip(r).after.uuid = "V"), [NO_STRIP]],
		["a path that is left", (r) => (strip(r).after.paths = 1), [NO_STRIP]],
		["no path to remove", (r) => (strip(r).before.paths = 0), [NO_STRIP]],
		[
			"another stripped file than the signed one",
			(r) => (strip(r).unsigned_masked_sha256 = D),
			[`${YEN}: differs without its signature`],
		],
		[
			"another result than the gates judged",
			(r) => (strip(r).after.sha256 = D),
			[`${YEN}: not the stripped file the candidate gates judged`],
		],
	];
	const FW = `${SPARKLE}/Versions/B/Autoupdate`;
	const LIST = "the signed items are not the bundle's code items, each once";
	const CALLS =
		"the calls are not one signature for each item with a time limit";
	const signing: [string, Edit, string[]][] = [
		[
			"the app signed before a tool",
			(r) => (r.order = ["", ...r.order.filter((p) => p !== "")]),
			standIn(ROOT)
				.order.filter((p) => p !== "")
				.map((p) => `${p}: signed after the app, which seals it`),
		],
		[
			"the framework signed before its helper",
			(r) => (r.order = [SPARKLE, ...r.order.filter((p) => p !== SPARKLE)]),
			standIn(ROOT)
				.order.filter((p) => p.startsWith(`${SPARKLE}/`))
				.map((p) => `${p}: signed after ${SPARKLE}, which seals it`),
		],
		[
			"an item signed twice",
			(r) => {
				r.order = [FW, ...r.order];
				r.codesign.signatures += 1;
			},
			[LIST],
		],
		[
			"an item that was not read",
			(r) => (r.items = r.items.filter((i) => i.path !== TOOL)),
			[
				"the read items are not the bundle's code items, each once",
				`unexplained signature difference item:${TOOL} (host null, reference present)`,
			],
		],
		["no time limit", (r) => (r.codesign.limit_seconds = 0), [CALLS]],
		[
			"another count of signatures",
			(r) => (r.codesign.signatures -= 1),
			[CALLS],
		],
		[
			"no call that judged",
			(r) => (r.codesign.calls = r.codesign.signatures),
			[CALLS],
		],
		[
			"a secure timestamp",
			(r) => (r.signature.secure_timestamps = 1),
			["a signature has a secure timestamp, which only Apple gives"],
		],
	];
	const run: [string, Edit, string[]][] = [
		[
			"unpacked",
			(r) => (r.verified.unpacked = false),
			["the signature is invalid after unpacking"],
		],
		[
			"image",
			(r) => (r.verified.hfs_image = false),
			["the signature is invalid on an HFS+ image"],
		],
		[
			"copy",
			(r) => (r.verified.copied_from_image = false),
			["the signature is invalid after a copy from the image"],
		],
		[
			"network",
			(r) => (r.sandbox.network_refused = false),
			["the sandbox did not refuse the network"],
		],
		[
			"tools",
			(r) => (r.sandbox.apple_tools_refused = false),
			["the sandbox did not refuse a tool that asks Apple"],
		],
		[
			"write",
			(r) => (r.sandbox.write_refused = false),
			["the sandbox did not refuse a write outside the scratch folder"],
		],
		[
			"LaunchServices",
			(r) => (r.launch_services.remaining = 1),
			["a LaunchServices record of the scratch folder is left"],
		],
	];
	const sig = (path: string, field: string, host: string, reference: string) =>
		`unexplained signature difference sig:${path}#${field} (host ${host}, reference ${reference})`;
	const GRANT = "com.apple.security.automation.apple-events";
	const identity: [string, Edit, string[]][] = [
		[
			"the kind",
			(r) => (r.signature.kind = "ad hoc"),
			["the copy's signature is ad hoc, not Developer ID"],
		],
		[
			"one ad hoc item",
			(r) => (item(r, TOOL).signature = "adhoc"),
			[
				`${TOOL}: not signed by the release's team`,
				sig(TOOL, "signature", "adhoc", "developer-id"),
			],
		],
		[
			"another team",
			(r) => (item(r, TOOL).team = "other"),
			[
				`${TOOL}: not signed by the release's team`,
				sig(TOOL, "team", "other", "release"),
			],
		],
		[
			"no hardened runtime",
			(r) => (item(r, "").flags = "none"),
			[
				"the app: the flags are none, not the hardened runtime",
				sig("", "flags", "none", "runtime"),
			],
		],
		[
			"another requirement",
			(r) => (item(r, TOOL).requirement = "other"),
			[sig(TOOL, "requirement", "other", "release")],
		],
		[
			"another identifier",
			(r) => (item(r, TOOL).identifier = "yazi2"),
			[sig(TOOL, "identifier", "yazi2", "yazi")],
		],
		[
			"an entitlement the release lacks",
			(r) => (item(r, "").entitlements.x = "sha256:1"),
			[
				"unexplained signature difference ent:#x (host present, reference absent)",
			],
		],
		[
			"a lost entitlement",
			(r) => delete item(r, "").entitlements[GRANT],
			[
				`unexplained signature difference ent:#${GRANT} (host absent, reference present)`,
			],
		],
	];
	for (const [group, cases] of Object.entries({
		source,
		files,
		strips,
		signing,
		run,
		identity,
	}))
		for (const [name, edit, want] of cases)
			test(`${group}: ${name}`, () => {
				expect(judge(edit)).toEqual(want);
			});

	test("another archive than the candidate's is no source", () => {
		expect(() => judge((r) => (r.source.tar_sha256 = D))).toThrow(
			"the archive is not that of the candidate's build",
		);
	});
	test("other host inputs than the tree's", () => {
		const text = canonicalJson(standIn(ROOT));
		expect(
			checkFindings(ROOT, text, { files: 1, sha256: `sha256:${D}` }),
		).toEqual(["the copy is of other host inputs than this tree holds"]);
	});
	test("a missing receipt and one that is not canonical", () => {
		expect(checkFindings(ROOT, null)).toEqual([`${SIGNED_RECEIPT} is missing`]);
		expect(checkFindings(ROOT, JSON.stringify(standIn(ROOT)), NOW)).toEqual([
			"the receipt is not canonical JSON",
		]);
	});
});

describe("the receipt holds no value of the certificate", () => {
	const { identity, team } = releaseIdentity(ROOT);
	const owner = must(/: (.+) \(/.exec(identity)?.[1]);
	const digest = must(releaseItems(ROOT)[0]).team;
	const found = (note: string) =>
		privateFindings(ROOT, canonicalJson({ ...standIn(ROOT), note }));
	test("each private value is named and not quoted", () => {
		expect(found("")).toEqual([]);
		expect(found(team)).toEqual(["the receipt holds the team identifier"]);
		expect(found(owner)).toEqual(["the receipt holds the certificate's owner"]);
		expect(found(identity)[0]).toBe("the receipt holds the certificate's name");
		expect(found(digest)).toEqual([
			"the receipt holds the team identifier's digest",
		]);
		for (const line of ["Authority=a", "TeamIdentifier=a", "Signature=a"])
			expect(found(line)).toEqual([
				"the receipt holds a line of codesign output",
			]);
	});
	test("a home path", () => {
		expect(found(`${process.env.HOME}/x`)).not.toEqual([]);
	});
	test("an item keeps only whose team and requirement it has", () => {
		const release = must(releaseItems(ROOT)[0]);
		const of = (edit: Partial<typeof release>) => {
			const i = publicItem({ ...release, ...edit }, release);
			return [i.team, i.requirement];
		};
		expect(of({})).toEqual(["release", "release"]);
		expect(of({ team: `sha256:${D}` })).toEqual(["other", "release"]);
		expect(of({ team: "none", requirement: "x" })).toEqual(["none", "other"]);
		const none = publicItem(release, undefined);
		expect([none.team, none.requirement]).toEqual(["other", "other"]);
	});
});

describe("a rehearsal", () => {
	const hash = "a".repeat(40);
	const adHoc: Edit = (r) => {
		r.signature.kind = "ad hoc";
		for (const i of r.items)
			Object.assign(i, {
				signature: "adhoc",
				flags: "adhoc,runtime",
				team: "none",
				requirement: "other",
			});
		item(r, TOOL).identifier = `yazi-${hash}`;
	};
	const rehearsed = (edit: Edit = () => undefined) =>
		rehearsalFindings(
			ROOT,
			edited((r) => {
				adHoc(r);
				edit(r);
			}),
			NOW,
		);
	test("passes with the differences that only the certificate makes", () => {
		expect(rehearsed()).toEqual([]);
	});
	test("fails on any other difference, as the signed copy would", () => {
		expect(rehearsed((r) => (item(r, TOOL).flags = "adhoc"))).toEqual([
			`unexpected signature difference sig:${TOOL}#flags (adhoc, release runtime)`,
		]);
		expect(rehearsed((r) => (item(r, "").entitlements.x = "y"))).toEqual([
			"unexpected signature difference ent:#x (present, release absent)",
		]);
		expect(rehearsed((r) => (item(r, TOOL).identifier = "a.out"))).toEqual([
			`unexpected signature difference sig:${TOOL}#identifier (a.out, release yazi)`,
		]);
		expect(rehearsed((r) => (r.modes.archive = D))).toEqual([
			"a file mode changed",
		]);
	});
	test("is never the copy the guest installs", () => {
		const r = edited(adHoc);
		const build = readBuild(ROOT);
		expect(derivationFindings(r, build)).toEqual([]);
		expect(identityFindings(r)).toHaveLength(1 + 2 * r.items.length);
		const root = tree(canonicalJson(edited(adHoc)));
		expect(() => signedCandidate(root)).toThrow(
			"the copy's signature is ad hoc, not Developer ID",
		);
	});
	test("a copy that a certificate signed is no rehearsal", () => {
		expect(rehearsalFindings(ROOT, standIn(ROOT), NOW)).toEqual([
			"the rehearsal's signature is Developer ID, not ad hoc",
			"the identity rule accepts a copy with no certificate",
		]);
	});
});

// ---------------------------------------------------------- the guest readers

/** The files a guest reader takes its pins from, with `receipt` as the signed copy's. */
function tree(receipt: string | null): string {
	const root = fresh("tree");
	putPins(ROOT, root);
	rmSync(join(root, SIGNED_RECEIPT));
	if (receipt !== null) writeFileSync(join(root, SIGNED_RECEIPT), receipt);
	return root;
}

describe("the candidate of a guest run", () => {
	test("is the signed copy, with the digests of the receipt alone", () => {
		const r = standIn(ROOT);
		const copy = signedCandidate(tree(canonicalJson(r)));
		expect(copy).toEqual(standInCopy(ROOT));
		const built = readBuild(ROOT);
		expect(copy.tar_sha256).toBe(r.archive.tar_sha256);
		expect(copy.manifest_sha256).toBe(r.archive.manifest_sha256);
		expect(copy.executable_sha256).toBe(sha256(`signed ${YEN}`));
		expect(copy.commit).toBe(built.receipt.commit);
		expect(copy.info_commit).toBe(built.receipt.bundle.yen_commit);
	});
	test("is missing without a receipt, and no other archive takes its place", () => {
		expect(() => signedCandidate(tree(null))).toThrow(
			`${SIGNED_RECEIPT} is missing`,
		);
	});
	test("is what every guest reader takes from the tree", () => {
		const copy = standInCopy(ROOT);
		const root = tree(canonicalJson(standIn(ROOT)));
		const pins = readPins(root);
		expect(pins.candidate).toEqual(pinOf(copy));
		rmSync(join(root, SIGNED_RECEIPT));
		expect(() => readPins(root)).toThrow(`${SIGNED_RECEIPT} is missing`);
		expect(releasePins(root)).toEqual(pins.release);
	});
	test("is the only archive the tar path takes without an argument", () => {
		const tar = join(fresh("tar"), "any.tar");
		writeFileSync(tar, "x");
		const take = (root: string) => () =>
			builtFromTar(root, tar, join(temp, "never"), undefined, NOW);
		expect(take(tree(null))).toThrow(`${SIGNED_RECEIPT} is missing`);
		expect(take(tree(canonicalJson(standIn(ROOT))))).toThrow(
			"the tar is not the signed copy of the candidate",
		);
		expect(existsSync(join(temp, "never"))).toBe(false);
	});
	test("is refused with a receipt that does not prove it", () => {
		const r = standIn(ROOT);
		r.modes.archive = D;
		expect(() => signedCandidate(tree(canonicalJson(r)))).toThrow(
			`${SIGNED_RECEIPT}: a file mode changed`,
		);
	});
});

test("the committed receipt proves the signed copy of its candidate", () => {
	using tree = recordTree(ROOT, [
		PACK_RECORD,
		CANDIDATE_AUDIT,
		RECORD_PATH,
		RELEASE_SIGNATURES,
		SIGNED_RECEIPT,
	]);
	expect(checkFindings(tree.root, read(SIGNED_RECEIPT))).toEqual([]);
});

test("decoder signing requires its own identifier and the published helper team", () => {
	const items = releaseItems(ROOT);
	const template = must(items.find((i) => i.identifier === "yen-svgthumb"));
	const decoder = {
		...template,
		identifier: "yen-zstd",
		path: "Contents/Resources/bin/yen-zstd",
		requirement: template.requirement.replace('"yen-svgthumb"', '"yen-zstd"'),
	};
	const expected = signingPolicy(ROOT).find((i) => i.path === decoder.path);
	expect(publicItem(decoder, expected).team).toBe("release");
	expect(publicItem(decoder, expected).requirement).toBe("release");
	expect(publicItem({ ...decoder, team: "different" }, expected).team).toBe(
		"other",
	);
	expect(
		publicItem({ ...decoder, requirement: template.requirement }, expected)
			.requirement,
	).toBe("other");
	expect(expected?.entitlements).toEqual({});
	expect(expected?.flags).toBe("runtime");
});
