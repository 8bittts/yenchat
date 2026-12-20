import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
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
import { join } from "node:path";
import { readCliLib, staticWebTarget } from "../scripts/rebuild/lib/web-target";
import { CliBundle } from "./fixtures/cli-bundle";

// `yen web` names the app copy it runs from and the pane it runs in
// (_docs/15-browser.md → CLI): the target is the executable that the CLI's own
// bundle declares, so a renamed or duplicated install reaches only itself, and
// a split names the pane so the app opens it in that pane's window.

// Each case starts bash and bun more than once; the host load swings widely.
setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const JXA_POST = join(import.meta.dir, "fixtures/jxa-post.ts");
const CLI = readFileSync(join(root, "yen-cli/commands/core/web"), "utf8");
const LIB = readCliLib(join(root, "yen-cli"));
const SURFACE = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";

/** A bundle folder with an Info.plist that declares `executable`, and that executable. */
function bundle(dir: string, name: string, executable: string | null): string {
	const contents = join(dir, name, "Contents");
	mkdirSync(join(contents, "Resources"), { recursive: true });
	mkdirSync(join(contents, "MacOS"), { recursive: true });
	if (executable !== null) {
		writeFileSync(
			join(contents, "Info.plist"),
			`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>${executable}</string>\n</dict>\n</plist>\n`,
		);
		const exe = join(contents, "MacOS", executable);
		writeFileSync(exe, "#!/bin/sh\n");
		chmodSync(exe, 0o755);
	}
	return join(contents, "Resources");
}

describe("the static target resolver on the checkout's CLI", () => {
	let dir = "";
	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "t280-")));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("every bundle name targets the executable its own Info.plist declares", () => {
		for (const [name, exe] of [
			["YEN.app", "yen"],
			["YENVerify.app", "yenverify"],
			["YEN 2.app", "yen"],
			["YEN Beta.app", "yen"],
			["Terminal Copy.app", "other"],
		] as const) {
			const resources = bundle(dir, name, exe);
			expect([name, staticWebTarget(CLI, resources, LIB)]).toEqual([
				name,
				join(dir, name, "Contents/MacOS", exe),
			]);
		}
	});

	test("a bundle with no Info.plist, or one whose executable is missing, names nothing", () => {
		expect(staticWebTarget(CLI, bundle(dir, "Bare.app", null), LIB)).toBe("");
		const resources = bundle(dir, "Gone.app", "yen");
		rmSync(join(dir, "Gone.app/Contents/MacOS/yen"));
		expect(staticWebTarget(CLI, resources, LIB)).toBe("");
	});
});

/** An executable at `path`, with its folders. */
function executable(path: string): string {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, "#!/bin/sh\n");
	chmodSync(path, 0o755);
	return path;
}

describe("the development checkout keeps its target", () => {
	let dir = "";
	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "t280-dev-")));
		mkdirSync(join(dir, "yen-cli"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("it targets the zig-out build when one exists, and names nothing otherwise", () => {
		const resources = join(dir, "yen-cli");
		expect(staticWebTarget(CLI, resources, LIB)).toBe("");
		const exe = executable(
			join(dir, "yen-terminal/ghostty/zig-out/YEN.app/Contents/MacOS/yen"),
		);
		expect(staticWebTarget(CLI, resources, LIB)).toBe(exe);
	});
});

describe("the osascript stand-in", () => {
	let dir = "";
	beforeEach(() => {
		dir = realpathSync(mkdtempSync(join(tmpdir(), "t280-jxa-")));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	let runs = 0;
	const run = (script: string) => {
		runs += 1;
		const posted = join(dir, `posted-${runs}.json`);
		const r = spawnSync(
			process.execPath,
			[JXA_POST, posted, "-l", "JavaScript", "-e", script],
			{
				encoding: "utf8",
				env: { PATH: "/usr/bin:/bin", NODE_ENV: "test" },
				timeout: 30_000,
			},
		);
		return {
			status: r.status,
			miss: existsSync(`${posted}.miss`),
			posted: existsSync(posted),
		};
	};

	test("fails a script that posts nothing, posts twice, or uses a bridge call it does not know", () => {
		const post =
			'$.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately("n", "", $({}), true);';
		expect(run('ObjC.import("Foundation");')).toEqual({
			status: 97,
			miss: true,
			posted: false,
		});
		expect(run(post + post)).toEqual({ status: 97, miss: true, posted: false });
		expect(
			run(
				'$.NSDistributedNotificationCenter.defaultCenter.postNotificationName("n", "", $({}), true);',
			),
		).toEqual({ status: 97, miss: true, posted: false });
		expect(run(post)).toEqual({ status: 0, miss: false, posted: true });
	});

	test("the CLI reaches osascript only through PATH", () => {
		expect(CLI).not.toMatch(/\/osascript\b/);
		expect(CLI).toMatch(/^\s*osascript -l JavaScript -e '/m);
	});
});

describe("yen web from a renamed copy", () => {
	let app: CliBundle;
	let exe = "";
	let posted = "";
	beforeEach(() => {
		app = new CliBundle(undefined, "YEN 2.app");
		app.infoPlist({ CFBundleExecutable: "yen" });
		exe = join(app.contents, "MacOS/yen");
		mkdirSync(join(app.contents, "MacOS"), { recursive: true });
		writeFileSync(exe, "#!/bin/sh\n");
		chmodSync(exe, 0o755);
		posted = join(app.root, "posted.json");
		// The stand-in runs the CLI's JXA against a fake bridge and never the
		// real osascript, so nothing reaches a running app.
		app.onPath(
			"osascript",
			`exec '${process.execPath}' '${JXA_POST}' '${posted}' "$@"`,
		);
	});
	afterEach(() => {
		const missed = existsSync(`${posted}.miss`)
			? readFileSync(`${posted}.miss`, "utf8")
			: "";
		app.remove();
		expect(missed).toBe("");
	});

	/** The processes `ps -xo pid=,comm=` lists. */
	const running = (...paths: string[]) =>
		app.onPath(
			"ps",
			`printf '1 %s\\n' ${paths.map((p) => `'${p}'`).join(" ")}`,
		);
	const userInfo = () =>
		existsSync(posted)
			? (JSON.parse(readFileSync(posted, "utf8")) as Record<string, string>)
			: null;

	/** Another YEN copy's executable, a real file outside this bundle. */
	const otherCopy = () =>
		executable(join(app.root, "Other/YEN.app/Contents/MacOS/yen"));
	/** The calls that reached osascript. */
	const posts = () => app.calls().filter((c) => c[0] === "osascript");

	test("is not running while only another YEN runs, and posts nothing", () => {
		running(otherCopy(), "/bin/zsh");
		app.onPath("pgrep", "exit 0");
		const status = app.run(["web", "status"]);
		expect([status.status, status.stdout]).toEqual([
			0,
			"YEN.app: not running\n",
		]);
		const open = app.run(["web", "open", "--split"]);
		expect(open.status).toBe(1);
		expect(open.stderr).toContain("is not running");
		expect(userInfo()).toBeNull();
		expect(posts()).toEqual([]);
	});

	test("posts a split with its own executable as the target and its pane's surface id", () => {
		running(otherCopy(), realpathSync(exe));
		const r = app.run(["web", "open", "--split", "http://localhost:3000"], {
			env: { YEN_SURFACE_ID: SURFACE },
		});
		expect([r.status, r.stdout]).toEqual([0, "ok\n"]);
		expect(userInfo()).toMatchObject({
			action: "open",
			notification: "com.yenchat.yen.webCommand",
			presentation: "split",
			schema_version: "2",
			surface_id: SURFACE,
			target_executable_path: realpathSync(exe),
			url: "http://localhost:3000",
		});
	});

	test("outside a pane it names no pane", () => {
		running(realpathSync(exe));
		const r = app.run(["web", "open", "--split"]);
		expect(r.status).toBe(0);
		const info = userInfo();
		expect(info?.target_executable_path).toBe(realpathSync(exe));
		expect(info && "surface_id" in info).toBe(false);
	});

	// `ps -o comm` shows the path a process was started by, which can pass
	// through a symlink (`/var` is one) while the CLI's target is physical.
	test("counts its copy as running when ps shows it by a path through a symlink", () => {
		const physical = realpathSync(exe);
		symlinkSync(app.root, join(app.root, "link"));
		const viaLink = join(app.root, "link", physical.slice(app.root.length + 1));
		const viaVar = physical.replace(/^\/private\/var\//, "/var/");
		expect(viaVar).not.toBe(physical);
		for (const shown of [viaLink, viaVar]) {
			app.forget();
			rmSync(posted, { force: true });
			running(shown);
			const r = app.run(["web", "status"]);
			expect([shown, r.status, r.stdout]).toEqual([shown, 0, "ok\n"]);
			expect(userInfo()?.target_executable_path).toBe(physical);
		}
	});

	test("a process with the same name in another folder does not count", () => {
		const twin = executable(
			join(app.root, "Twin/YEN 2.app/Contents/MacOS/yen"),
		);
		running(twin);
		expect(app.run(["web", "status"]).stdout).toBe("YEN.app: not running\n");
		expect(posts()).toEqual([]);
	});

	test("the documented override names the target, and only that executable counts as running", () => {
		const other = otherCopy();
		const env = {
			YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH: "1",
			YEN_WEB_TARGET_EXECUTABLE_PATH: other,
		};
		running(realpathSync(exe));
		expect(app.run(["web", "status"], { env }).stdout).toBe(
			"YEN.app: not running\n",
		);
		running(other);
		const r = app.run(["web", "status"], { env });
		expect(r.status).toBe(0);
		expect(userInfo()?.target_executable_path).toBe(other);
	});

	test("an override spelled another way still finds its running executable", () => {
		const physical = realpathSync(exe);
		running(physical);
		for (const spelled of [
			physical.replace("/Contents/", "/Contents//"),
			physical.replace(/^\/private\/var\//, "/var/"),
		]) {
			rmSync(posted, { force: true });
			const r = app.run(["web", "status"], {
				env: {
					YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH: "1",
					YEN_WEB_TARGET_EXECUTABLE_PATH: spelled,
				},
			});
			expect([spelled, r.status, r.stdout]).toEqual([spelled, 0, "ok\n"]);
			expect(userInfo()?.target_executable_path).toBe(physical);
		}
	});

	test("an override naming no file counts as not running", () => {
		running(realpathSync(exe), "/Users/dev/Gone.app/Contents/MacOS/yen");
		const env = {
			YEN_WEB_ALLOW_TARGET_EXECUTABLE_PATH: "1",
			YEN_WEB_TARGET_EXECUTABLE_PATH: "/Users/dev/Gone.app/Contents/MacOS/yen",
		};
		expect(app.run(["web", "status"], { env }).stdout).toBe(
			"YEN.app: not running\n",
		);
		expect(posts()).toEqual([]);
	});
});

// Inside a bundle the CLI posts only with a target: an untargeted post reaches
// every running YEN, which is what naming the copy exists to prevent.
describe("yen web from a bundle that cannot name its executable", () => {
	let app: CliBundle;
	beforeEach(() => {
		app = new CliBundle(undefined, "YEN.app");
		app.onPath("osascript", "exit 0");
		app.onPath("pgrep", "exit 0");
		app.onPath("ps", "printf '1 %s\\n' /Users/dev/YEN.app/Contents/MacOS/yen");
	});
	afterEach(() => app.remove());

	const cases: [string, () => void][] = [
		[
			"no CFBundleExecutable",
			() => app.infoPlist({ CFBundleIdentifier: "com.yenchat.yen" }),
		],
		[
			"a malformed Info.plist",
			() =>
				writeFileSync(
					join(app.contents, "Info.plist"),
					"<plist><dict><key>CFBundleExecutable</key>",
				),
		],
		[
			"no Info.plist",
			() => rmSync(join(app.contents, "Info.plist"), { force: true }),
		],
		[
			"a missing executable",
			() => app.infoPlist({ CFBundleExecutable: "yen" }),
		],
		[
			"an executable name with a slash",
			() => app.infoPlist({ CFBundleExecutable: "../yen" }),
		],
	];
	for (const [label, setup] of cases) {
		test(`${label}: every command fails and posts nothing`, () => {
			setup();
			for (const args of [
				["web", "status"],
				["web", "reload"],
				["web", "open", "--split"],
			]) {
				const r = app.run(args);
				expect([label, args.join(" "), r.status]).toEqual([
					label,
					args.join(" "),
					1,
				]);
				expect(r.stderr).toContain("cannot name its own executable");
			}
			expect(app.calls().filter((c) => c[0] === "osascript")).toEqual([]);
		});
	}
});

// The CLI reads the app's JSON answer with the base system only: on a Mac
// without the Command Line Tools, /usr/bin/python3 is a shim that prints the
// xcode-select note and asks to install the tools. Each outcome below is the
// answer contract the CLI has always kept: an accepted answer prints its
// message and the acknowledged executable and exits 0, a rejected one prints
// its message (or a default) to stderr and exits 2, and an answer it cannot
// read exits 3.
describe("yen web reads the app's answer without python3", () => {
	let app: CliBundle;
	let exe = "";
	let posted = "";
	const NOTE =
		"xcode-select: note: No developer tools were found, requesting install.";
	beforeEach(() => {
		app = new CliBundle(undefined, "YEN.app");
		app.infoPlist({ CFBundleExecutable: "yen" });
		exe = executable(join(app.contents, "MacOS/yen"));
		posted = join(app.root, "posted.json");
		app.onPath("ps", `printf '1 %s\\n' '${realpathSync(exe)}'`);
		app.onPath("python3", `echo '${NOTE}' >&2\nexit 1`);
		osascript("");
	});
	afterEach(() => app.remove());

	/** The osascript stand-in, then `after` once the answer is written. */
	const osascript = (after: string) =>
		app.onPath(
			"osascript",
			`'${process.execPath}' '${JXA_POST}' '${posted}' "$@" || exit $?\n${after}`,
		);
	const answer = (reply: string, args = ["web", "reload"]) => {
		const r = app.run(args, { env: { YEN_TEST_REPLY: reply } });
		// A run that leaves its answer file is recorded, and the file removed,
		// so a failing run does not litter /tmp.
		const answerFile = userInfo()?.response_path;
		leftBehind = answerFile ? existsSync(answerFile) : false;
		if (answerFile) rmSync(answerFile, { force: true });
		return { status: r.status, stdout: r.stdout, stderr: r.stderr };
	};
	let leftBehind = false;
	const userInfo = () =>
		existsSync(posted)
			? (JSON.parse(readFileSync(posted, "utf8")) as Record<string, string>)
			: null;
	const noPython = () =>
		expect(app.calls().filter((c) => c[0] === "python3")).toEqual([]);

	test("an accepted answer prints its message without the surrounding spaces", () => {
		expect(answer('{"accepted":true,"message":"  Reloaded  "}')).toEqual({
			status: 0,
			stdout: "Reloaded\n",
			stderr: "",
		});
		expect(answer('{"accepted":true}')).toEqual({
			status: 0,
			stdout: "",
			stderr: "",
		});
		noPython();
	});

	test("a message keeps the spaces inside it and loses only those at its ends", () => {
		const reply = JSON.stringify({
			accepted: false,
			message: "\n\t first line\n   second line  \n",
		});
		expect(answer(reply)).toEqual({
			status: 2,
			stdout: "",
			stderr: "yen web: first line\n   second line\n",
		});
		noPython();
	});

	test("an accepted answer prints the executable that acknowledged it", () => {
		const reply = JSON.stringify({
			accepted: true,
			message: 'Browser "split" is open',
			acknowledged_executable_path: realpathSync(exe),
		});
		expect(answer(reply, ["web", "status"])).toEqual({
			status: 0,
			stdout: `Browser "split" is open\nacknowledged_executable=${realpathSync(exe)}\n`,
			stderr: "",
		});
		noPython();
	});

	test("a rejected answer prints its message to stderr and exits 2", () => {
		expect(
			answer('{"accepted":false,"message":"no browser split is open"}'),
		).toEqual({
			status: 2,
			stdout: "",
			stderr: "yen web: no browser split is open\n",
		});
		noPython();
	});

	test("a message that starts with -n or holds a backslash prints as written", () => {
		const message = "-n stays \\c and \\n stay";
		expect(answer(JSON.stringify({ accepted: false, message }))).toEqual({
			status: 2,
			stdout: "",
			stderr: `yen web: ${message}\n`,
		});
		expect(answer(JSON.stringify({ accepted: true, message }))).toEqual({
			status: 0,
			stdout: `${message}\n`,
			stderr: "",
		});
		noPython();
	});

	test("a rejected answer without a message, or with no accepted field, says it was rejected", () => {
		for (const reply of ['{"accepted":false}', '{"message":"   "}', "{}"]) {
			expect([reply, answer(reply)]).toEqual([
				reply,
				{ status: 2, stdout: "", stderr: "yen web: command was rejected\n" },
			]);
		}
		noPython();
	});

	test("malformed JSON exits 3 and says the answer could not be read", () => {
		const r = answer("not json");
		expect([r.status, r.stdout]).toEqual([3, ""]);
		expect(r.stderr).toStartWith("yen web: could not read app response: ");
		expect(r.stderr).not.toContain("xcode-select");
		noPython();
	});

	test("an answer file the CLI cannot open exits 3 and says the answer could not be read", () => {
		osascript('chmod 000 "$YEN_WEB_RESPONSE_PATH"');
		const r = answer('{"accepted":true,"message":"ok"}');
		expect([r.status, r.stdout]).toEqual([3, ""]);
		expect(r.stderr).toStartWith("yen web: could not read app response: ");
		expect(r.stderr).not.toContain("xcode-select");
		noPython();
	});

	test("every answer the CLI reads leaves no answer file in /tmp", () => {
		const cases: [string, string, number][] = [
			["accepted", '{"accepted":true,"message":"ok"}', 0],
			["rejected", '{"accepted":false,"message":"no"}', 2],
			["rejected without a message", '{"accepted":false}', 2],
			["malformed", "not json", 3],
		];
		for (const [label, reply, status] of cases) {
			expect([label, answer(reply).status, leftBehind]).toEqual([
				label,
				status,
				false,
			]);
		}
		osascript('chmod 000 "$YEN_WEB_RESPONSE_PATH"');
		expect(["unreadable", answer("{}").status, leftBehind]).toEqual([
			"unreadable",
			3,
			false,
		]);
	});

	test("an answer that never arrives is reported as not acknowledged", () => {
		osascript(': > "$YEN_WEB_RESPONSE_PATH"');
		expect(answer('{"accepted":true,"message":"ok"}')).toEqual({
			status: 1,
			stdout: "",
			stderr: "yen web: YEN.app did not acknowledge the browser command\n",
		});
		noPython();
	});
});
