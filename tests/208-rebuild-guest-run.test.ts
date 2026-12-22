import { afterAll, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { machinePrivacyContext } from "../scripts/lib/rebuild-data";
import { privateTokenFindings } from "../scripts/rebuild/17-guest-evaluation";
import { cloneName, parseParams } from "../scripts/rebuild/28-guest-run";
import { blockSwift } from "../scripts/rebuild/62-fixture-home";
import { parseSession } from "../scripts/rebuild/lib/guest-boot";
import {
	guestExitMessage,
	guestShellCommand,
	limactlCommand,
	parseHostMeasure,
	requireSafe,
	sshArgv,
	validInstanceName,
	validSshTarget,
} from "../scripts/rebuild/lib/guest-remote";
import {
	fixtureScript,
	installFromUrlScript,
} from "../scripts/rebuild/lib/guest-run";
import {
	buildFixture,
	FIXTURE_PANE,
} from "../scripts/rebuild/lib/upgrade-fixture";
import { stubSsh } from "./fixtures/stub-ssh";

// The guest run harness (_docs/16-rebuild.md → Reference runs in the guest).
// Its command builders place names on a remote command line, and its parsers
// turn collector output into committed shapes; each must refuse what is
// unsafe or malformed instead of passing it on as "nothing changed".

describe("command builders refuse unsafe names", () => {
	test("instance names", () => {
		expect(validInstanceName("yen-ref-base")).toBe(true);
		for (const bad of [
			"",
			"-x",
			"a b",
			"a;rm",
			"a$(id)",
			"a'b",
			"a/b",
			"x".repeat(60),
		]) {
			expect(validInstanceName(bad)).toBe(false);
			expect(() => limactlCommand("start", bad)).toThrow();
			expect(() => guestShellCommand(bad)).toThrow();
		}
	});

	test("ssh targets", () => {
		expect(validSshTarget("dev@host-a.local")).toBe(true);
		expect(validSshTarget("host-a")).toBe(true);
		for (const bad of [
			"",
			"-oProxyCommand=x",
			"dev@-host",
			"a b",
			"dev@host;id",
			"dev@host`id`",
		]) {
			expect(validSshTarget(bad)).toBe(false);
			expect(() => sshArgv(bad, "true")).toThrow();
			expect(() => requireSafe(bad, "yen-ref-base")).toThrow();
		}
	});

	test("limactl arguments, run ids, labels, URLs and config lines", () => {
		expect(() =>
			limactlCommand("start", "ok", ["--timeout", "2m;id"]),
		).toThrow();
		expect(() => cloneName("Bad Id")).toThrow();
		expect(cloneName("ref-fresh-on")).toBe("yen-run-ref-fresh-on");
		expect(() =>
			installFromUrlScript("http://example.com/a.dmg", "0".repeat(64)),
		).toThrow();
		expect(() =>
			installFromUrlScript("https://example.com/a.dmg;id", "0".repeat(64)),
		).toThrow();
		expect(() =>
			fixtureScript("/tmp/x", "0".repeat(64), ["command = /bin/zsh; id"]),
		).toThrow();
		const argv = (values: Record<string, string>) => (name: string) =>
			values[name];
		const base = { "--run-id": "r1", "--fixture": "fresh", "--sessions": "on" };
		expect(() =>
			parseParams(argv({ ...base, "--run-id": "R 1" }), []),
		).toThrow();
		expect(() =>
			parseParams(argv({ ...base, "--fixture": "home" }), []),
		).toThrow();
		expect(() =>
			parseParams(argv({ ...base, "--sessions": "yes" }), []),
		).toThrow();
		expect(() => parseParams(argv(base), ["command = $(id)"])).toThrow();
		expect(() =>
			parseParams(argv({ ...base, "--app": "url:https://x/a.dmg" }), []),
		).toThrow();
		expect(parseParams(argv(base), []).app.version).toBe("1.313");
	});
});

describe("parsers fail on empty and malformed input", () => {
	test("session probe and host measure", () => {
		expect(() => parseSession("console_user=self\n")).toThrow("missing");
		expect(() =>
			parseHostMeasure("disk_free_gib=\npressure_level=1\n"),
		).toThrow();
	});
});

/** The chunk types of a PNG whose stored CRC is wrong; a decoder such as wuffs rejects such a file. */
function badPngChunks(png: Buffer): string[] {
	const bad: string[] = [];
	let offset = 8;
	while (offset < png.length) {
		const length = png.readUInt32BE(offset);
		const typed = png.subarray(offset + 4, offset + 8 + length);
		if (crc32(typed) >>> 0 !== png.readUInt32BE(offset + 8 + length))
			bad.push(typed.subarray(0, 4).toString("ascii"));
		offset += 12 + length;
	}
	return bad;
}

describe("the synthetic home decodes where the reference reads it", () => {
	// The reference run on the synthetic home showed `wuffs_png: decode
	// err=png: bad checksum` and no terminal surface: 1.313 decodes the
	// configured background image before it starts the pane.
	test("every PNG the fixture writes has valid chunk checksums", () => {
		const work = mkdtempSync(join(tmpdir(), "yen-208-"));
		try {
			const home = join(work, "home");
			buildFixture(home, blockSwift(process.cwd()));
			const png = readFileSync(
				join(
					home,
					"Library/Application Support/com.yenchat.yen/backgrounds/fixture.png",
				),
			);
			expect(badPngChunks(png)).toEqual([]);
			const icns = readFileSync(join(home, ".config/yen/YEN.icns"));
			expect(badPngChunks(icns.subarray(16))).toEqual([]);
			const broken = Buffer.from(png);
			broken[broken.length - 13] = (broken[broken.length - 13] ?? 0) ^ 0xff;
			expect(badPngChunks(broken)).toEqual(["IDAT"]);
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});
});

describe("the synthetic home's session records have the shapes 1.313 writes", () => {
	// A sessions-on guest run of 1.313 wrote `zmx/bin/zmx-<16 lowercase hex>`
	// (PersistentSessionReaper.unusedBinaryCopies only treats that name as a
	// copy), `<pane>.owner` and `<pane>.zmx` with mode 0644, and `<pane>.tty`
	// with mode 0600 holding the inner pty path.
	test("record names and modes", () => {
		const work = mkdtempSync(join(tmpdir(), "yen-208-"));
		try {
			const home = join(work, "home");
			buildFixture(home, blockSwift(process.cwd()));
			const zmx = join(home, ".local/state/yen/zmx");
			const mode = (name: string) =>
				(statSync(join(zmx, name)).mode & 0o777).toString(8);
			const binary = readFileSync(join(zmx, `${FIXTURE_PANE}.zmx`), "utf8");
			expect(binary).toMatch(
				/\/\.local\/state\/yen\/zmx\/bin\/zmx-[0-9a-f]{16}$/,
			);
			expect(mode(`${FIXTURE_PANE}.owner`)).toBe("644");
			expect(mode(`${FIXTURE_PANE}.zmx`)).toBe("644");
			expect(mode(`${FIXTURE_PANE}.tty`)).toBe("600");
			expect(readFileSync(join(zmx, `${FIXTURE_PANE}.tty`), "utf8")).toMatch(
				/^\/dev\/ttys\d{3}$/,
			);
			expect(mode(".")).toBe("700");
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	});
});

describe("committed guest records", () => {
	const root = process.cwd();
	const committed = () =>
		(readdirSync(join(root, "rebuild/guest"), { recursive: true }) as string[])
			.filter((n) => n.endsWith(".json"))
			.map((n) => `rebuild/guest/${n}`);

	test("every committed guest file passes the privacy check, and a planted name fails it", () => {
		const ctx = { privacy: machinePrivacyContext(), forbid: ["guest-host-a"] };
		const files = committed();
		expect(files.length).toBeGreaterThan(30);
		for (const path of files)
			expect(
				privateTokenFindings(readFileSync(join(root, path), "utf8"), ctx),
			).toEqual([]);
		const planted = '{"path":"/Users/dev/guest-host-a/.zshrc"}';
		expect(privateTokenFindings(planted, ctx).length).toBeGreaterThan(0);
	});
});

// The reaper run stopped at "guest script exited 1:" with nothing after it: the
// script had printed its reason on standard output, and the error named only
// the error stream.
describe("the error of a failed guest script", () => {
	test("names the end of the script's output beside its error stream", () => {
		expect(guestExitMessage(1, "", "app_running=yes\n")).toBe(
			"guest script exited 1:  | output: app_running=yes",
		);
		expect(guestExitMessage(2, "rm: no such file\n", "")).toBe(
			"guest script exited 2: rm: no such file",
		);
		const long = `${"x".repeat(5000)}\nlast=1\n`;
		const cut = guestExitMessage(1, "", long);
		expect(cut.endsWith("last=1")).toBe(true);
		expect(cut.length).toBeLessThan(700);
	});
});

// `executeIn` against a stand-in `ssh` on the PATH: no connection is made.
const DRIVER = `
const { executeIn, step } = await import(process.env.RUNNER);
const target = "dev@build-host", clone = "yen-run-t1";
const ran = executeIn(target, "yen-ref-base", clone, "t1", (steps) => {
	step(steps, target, clone, "work", process.env.STUB_PART + '\\necho "marker=work"');
	return "kept";
});
console.log(JSON.stringify({ result: ran.result, after: ran.after }));
`;

describe("a guest run always removes its clone", () => {
	const scratch: string[] = [];
	afterAll(() => {
		for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
	});

	async function run(
		part: string,
		fail = "",
		during?: (dir: string, pid: number) => Promise<void>,
	) {
		const dir = mkdtempSync(join(tmpdir(), "yen-208-ssh-"));
		scratch.push(dir);
		writeFileSync(join(dir, "driver.ts"), DRIVER);
		const child = spawn(process.execPath, [join(dir, "driver.ts")], {
			// Its own process group, as a command in a terminal has.
			detached: true,
			env: {
				...stubSsh(dir, fail),
				RUNNER: join(import.meta.dir, "../scripts/rebuild/28-guest-run.ts"),
				STUB_PART: part,
			},
		});
		let output = "";
		child.stdout.on("data", (d) => {
			output += d;
		});
		child.stderr.on("data", (d) => {
			output += d;
		});
		const ended = new Promise<number | null>((done) => {
			child.on("close", (code) => done(code));
		});
		await during?.(dir, child.pid as number);
		const code = await ended;
		const log = readFileSync(join(dir, "log"), "utf8").split("\n");
		return {
			code,
			output,
			deletes: log.filter((l) => / delete /.test(l)).length,
			left: existsSync(join(dir, "clone")),
		};
	}

	test("after a run that ends well", async () => {
		const r = await run("stub-ok");
		expect(r.output).toContain('"result":"kept"');
		expect(r).toMatchObject({ code: 0, deletes: 1, left: false });
	}, 30_000);

	test("after Control-C in the middle of a step", async () => {
		const r = await run("stub-hang", "", async (dir, pid) => {
			while (!existsSync(join(dir, "hangs"))) await Bun.sleep(50);
			process.kill(-pid, "SIGINT");
		});
		expect(r.output).toContain("FAIL|guest-run|run=t1");
		expect(r).toMatchObject({ code: 1, left: false });
	}, 30_000);

	test("after a clone command that failed part of the way", async () => {
		const r = await run("stub-ok", "clone");
		expect(r.output).toContain("limactl clone exited 1");
		expect(r).toMatchObject({ code: 1, left: false });
	}, 30_000);

	test("but never a clone that was there before the run", async () => {
		const r = await run("stub-ok", "exists");
		expect(r).toMatchObject({ code: 1, deletes: 0 });
	}, 30_000);

	test("with a second try when the first delete fails", async () => {
		const r = await run("stub-ok", "delete-once");
		expect(r.output).toContain('"deleted":true');
		expect(r).toMatchObject({ code: 0, deletes: 2, left: false });
	}, 30_000);

	test("and keeps a finished run's result when the host cannot be measured afterwards", async () => {
		const r = await run("stub-ok", "measure");
		expect(r.output).toContain('"result":"kept"');
		expect(r).toMatchObject({ code: 0, left: false });
	}, 30_000);

	test("and an error names neither the guest host nor its user", async () => {
		const r = await run("stub-refused");
		expect(r.output).toContain("Permission denied (publickey)");
		expect(r.output).not.toMatch(/\bdev\b|build-host/);
	}, 30_000);

	// A guest that has just started can hold a shell without an answer. The boot
	// waits ask again after a call that failed, so a call that hangs must be one.
	test("and a remote command that never answers is a failed one, not the end of the run", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-208-ssh-"));
		scratch.push(dir);
		writeFileSync(join(dir, "ssh"), "#!/bin/sh\nexec /bin/sleep 30\n", {
			mode: 0o755,
		});
		const lib = join(import.meta.dir, "../scripts/rebuild/lib/guest-remote.ts");
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`const { ssh } = await import(${JSON.stringify(lib)}); const r = ssh("dev@build-host", "true", undefined, 1); console.log(r.status, r.stderr);`,
			],
			{
				env: { ...process.env, PATH: `${dir}:${process.env.PATH}` },
				stderr: "pipe",
			},
		);
		expect(await new Response(child.stdout).text()).toBe(
			"null no answer in 1 s\n",
		);
	}, 30_000);

	// The runtime capture took a file that an earlier run had left at the same
	// place for its own when the pull failed.
	test("and a file that could not be pulled is an error, not an older file", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-208-ssh-"));
		scratch.push(dir);
		const runner = join(import.meta.dir, "../scripts/rebuild/28-guest-run.ts");
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`const { pullScratch } = await import(${JSON.stringify(runner)}); pullScratch("dev@build-host", "yen-run-t1", "capture.json", ${JSON.stringify(join(dir, "capture.json"))});`,
			],
			{ env: stubSsh(dir, "pull"), stderr: "pipe" },
		);
		const error = await new Response(child.stderr).text();
		expect(error).toContain("pull of capture.json exited 1");
		expect(await child.exited).toBe(1);
	}, 30_000);

	// The upgrade run booted its guest and then failed, because the fixture home
	// of the run before it was still in the work folder.
	test("and the fixture home is built anew in a work folder used before", async () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-208-ssh-"));
		scratch.push(dir);
		const runner = join(import.meta.dir, "../scripts/rebuild/28-guest-run.ts");
		const child = Bun.spawn(
			[
				process.execPath,
				"-e",
				`const { pushFixture } = await import(${JSON.stringify(runner)});
				const ctx = { target: "dev@build-host", clone: "yen-run-t1", work: ${JSON.stringify(dir)}, steps: [], params: { runId: "t1", fixture: "current", config: [] } };
				for (const _ of [1, 2]) try { pushFixture(ctx); } catch (e) { console.log(e.message); }`,
			],
			{ env: stubSsh(dir), stderr: "pipe" },
		);
		// The stand-in's fixture step says nothing of the build path, which is the
		// last thing the function looks at.
		expect(await new Response(child.stdout).text()).toBe(
			"fixture build path left in the guest copy\n".repeat(2),
		);
	}, 60_000);
});
