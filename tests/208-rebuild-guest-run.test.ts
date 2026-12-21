import { describe, expect, test } from "bun:test";
import {
	existsSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { crc32 } from "node:zlib";
import { machinePrivacyContext, sha256 } from "../scripts/lib/rebuild-data";
import { privateTokenFindings } from "../scripts/rebuild/17-guest-evaluation";
import { cloneName, parseParams } from "../scripts/rebuild/28-guest-run";
import {
	build,
	coverageFills,
	GRN_ROWS,
	RECONCILE_RECORD,
	RWS_ROWS,
} from "../scripts/rebuild/29-guest-reconcile";
import { blockSwift } from "../scripts/rebuild/62-fixture-home";
import { parseSession } from "../scripts/rebuild/lib/guest-boot";
import {
	diffSnapshots,
	parseKeychainDump,
	parsePoll,
	parsePrefDiff,
	parsePs,
	parseSnapshot,
	sanitize,
} from "../scripts/rebuild/lib/guest-collect";
import { COVERAGE_FILLS } from "../scripts/rebuild/lib/guest-coverage";
import { reconcile } from "../scripts/rebuild/lib/guest-reconcile";
import {
	fixtureMatch,
	shimChains,
	socketPaths,
} from "../scripts/rebuild/lib/guest-record";
import {
	guestShellCommand,
	limactlCommand,
	parseHostMeasure,
	requireSafe,
	sshArgv,
	validInstanceName,
	validSshTarget,
} from "../scripts/rebuild/lib/guest-remote";
import {
	EXEMPTIONS,
	locationRules,
	prefRules,
	rwsRules,
} from "../scripts/rebuild/lib/guest-rules";
import {
	captureScript,
	fixtureScript,
	installFromUrlScript,
} from "../scripts/rebuild/lib/guest-run";
import {
	buildFixture,
	FIXTURE_PANE,
} from "../scripts/rebuild/lib/upgrade-fixture";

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
		expect(() => captureScript("x;id")).toThrow();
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
	const snap =
		"R\tHOME\tpresent\nD\t0755\t0\t-\tHOME\t.\nF\t0644\t2\tabc\tHOME\ta\\tb\nW\t0\nEND\n";

	test("snapshot", () => {
		expect(parseSnapshot(snap).entries.get("HOME/a\tb")?.size).toBe(2);
		expect(() => parseSnapshot("")).toThrow("empty");
		expect(() => parseSnapshot(snap.replace("END\n", ""))).toThrow("END");
		expect(() => parseSnapshot(snap.replace("0644", "rw"))).toThrow(
			"malformed",
		);
		expect(() => parseSnapshot("R\tHOME\tpresent\nW\t0\nEND\n")).toThrow(
			"no entry",
		);
	});

	test("snapshot diff names added, removed and changed entries", () => {
		const before = parseSnapshot(snap);
		const after = parseSnapshot(
			snap
				.replace("\tabc\t", "\tdef\t")
				.replace("W\t0", "F\t0600\t1\tx\tHOME\tnew\nW\t0"),
		);
		const changes = diffSnapshots(before, after).map(
			(c) => `${c.change}:${c.path}`,
		);
		expect(changes).toEqual(["changed:HOME/a\tb", "added:HOME/new"]);
		expect(diffSnapshots(after, before).map((c) => c.change)).toContain(
			"removed",
		);
	});

	test("preference diff", () => {
		const good =
			'{"domain":"d","key":"k","change":"added","type":"bool","shape":"bool"}\n{"end":true,"domains":3}\n';
		expect(parsePrefDiff(good)).toHaveLength(1);
		expect(() => parsePrefDiff("")).toThrow("empty");
		expect(() => parsePrefDiff("not json\n")).toThrow("not JSON");
		expect(() =>
			parsePrefDiff(good.replace('{"end":true,"domains":3}', "")),
		).toThrow("end line");
		expect(() => parsePrefDiff('{"end":true,"domains":0}\n')).toThrow(
			"end line",
		);
		expect(() => parsePrefDiff(good.replace('"added"', '"moved"'))).toThrow(
			"malformed",
		);
	});

	test("keychain dump", () => {
		const dump =
			'keychain: "/x/login.keychain-db"\nclass: "genp"\nattributes:\n    "acct"<blob>="cursor-plan"\n    "svce"<blob>="com.yenchat.yen.token-usage"\n';
		expect(parseKeychainDump(dump)).toEqual([
			{
				class: "genp",
				service: "com.yenchat.yen.token-usage",
				account: "cursor-plan",
				label: "",
			},
		]);
		expect(() => parseKeychainDump("")).toThrow("no keychain");
		expect(() => parseKeychainDump("security: error")).toThrow("no keychain");
	});

	test("process lists and the poller", () => {
		expect(
			parsePs(
				"  1 0 /sbin/launchd\n 20 1 /Applications/YEN.app/Contents/MacOS/yen\n",
			),
		).toHaveLength(2);
		expect(() => parsePs("")).toThrow("empty");
		expect(() => parsePs("launchd\n")).toThrow("malformed");
		expect(() => parsePoll("")).toThrow("no sample");
		const poll =
			"@ 100.0\n 1 0 /sbin/launchd\n 20 1 /Applications/YEN.app/Contents/MacOS/yen\n 30 20 /bin/sh\n 31 30 /usr/bin/strings\n";
		const names = {
			home: "/Users/someone",
			user: "someone",
			host: "guest",
			darwinUser: "/var/folders/xx/yy",
		};
		const found = shimChains(poll, 99, names);
		expect(found.chains[0]?.chain).toEqual([
			"/usr/bin/strings",
			"/bin/sh",
			"/Applications/YEN.app/Contents/MacOS/yen",
			"/sbin/launchd",
		]);
		expect(found.chains[0]?.first_seconds).toBe(1);
	});

	test("socket paths come from the NAME column of unix rows, which have no NODE value", () => {
		const lsof = [
			"COMMAND    PID USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME",
			"zmx-a7126 1725   dev    5u  unix 0xc5f013f3d81d3d53      0t0      /Users/someone/.local/state/yen/zmx/0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9",
			"zmx-a7126 1720   dev    4u  unix 0x4e38b2898df81f2c      0t0      ->0x818dfe489c2ffc46",
			"other      999   dev    3u  unix 0x6f7d716bae1bd95f      0t0      /private/var/run/other.sock",
		].join("\n");
		const names = {
			home: "/Users/someone",
			user: "someone",
			host: "guest",
			darwinUser: "/var/folders/xx/yy",
		};
		expect(socketPaths(lsof, new Set([1720, 1725]), names)).toEqual([
			"$HOME/.local/state/yen/zmx/<uuid>",
		]);
		expect(socketPaths(lsof, new Set([999]), names)).toEqual([
			"/private/var/run/other.sock",
		]);
		expect(socketPaths(lsof, new Set([1]), names)).toEqual([]);
	});

	test("session probe, host measure and fixture digests", () => {
		expect(() => parseSession("console_user=self\n")).toThrow("missing");
		expect(() =>
			parseHostMeasure("disk_free_gib=\npressure_level=1\n"),
		).toThrow();
		expect(() => fixtureMatch("", [])).toThrow("END");
		const committed = [{ path: "a", kind: "file", size: 1, sha256: "x" }];
		expect(fixtureMatch("1\tx\ta\nEND\n", committed).mismatches).toEqual([]);
		expect(fixtureMatch("1\ty\ta\nEND\n", committed).mismatches).toEqual(["a"]);
		expect(
			fixtureMatch("1\tx\ta\n1\tx\tb\nEND\n", committed).mismatches,
		).toEqual(["extra:b"]);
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
			buildFixture(home, blockSwift(process.cwd()), "current");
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
			buildFixture(home, blockSwift(process.cwd()), "current");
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

describe("sanitizing", () => {
	test("replaces the guest's home, user, host, UUIDs and addresses", () => {
		const names = {
			home: "/Users/someone",
			user: "someone",
			host: "lima-guest",
			darwinUser: "/var/folders/ab/cd",
		};
		const out = sanitize(
			"/Users/someone/x /var/folders/ab/cd/T/y someone@lima-guest lima-guest.local 10.0.0.2 0F1E2D3C-4B5A-4978-8695-A4B3C2D1E0F9 /dev/ttys004",
			names,
		);
		expect(out).toBe(
			"$HOME/x $DARWIN_USER/T/y <user-at-host> <mdns-host> <dotted-quad> <uuid> /dev/ttys<N>",
		);
		expect(sanitize("user someone on lima-guest", names)).toBe(
			"user <guest-user> on <guest-host>",
		);
	});
});

describe("committed guest records", () => {
	const root = process.cwd();
	const committed = () =>
		["rebuild/guest", "rebuild/guest/runs", "rebuild/guest/probes"]
			.filter((dir) => existsSync(join(root, dir)))
			.flatMap((dir) =>
				readdirSync(join(root, dir))
					.filter((n) => n.endsWith(".json"))
					.map((n) => `${dir}/${n}`),
			)
			.concat([GRN_ROWS, RWS_ROWS]);

	test("the reconciliation regenerates byte for byte and names each run record's digest", () => {
		const { outputs, findings } = build(root);
		expect(findings).toEqual([]);
		for (const [path, text] of outputs)
			expect(readFileSync(join(root, path), "utf8")).toBe(text);
		const record = JSON.parse(
			readFileSync(join(root, RECONCILE_RECORD), "utf8"),
		);
		expect(record.runs.length).toBeGreaterThanOrEqual(4);
		for (const run of record.runs as { path: string; sha256: string }[])
			expect(sha256(readFileSync(join(root, run.path), "utf8"))).toBe(
				run.sha256,
			);
		const rows = readFileSync(join(root, GRN_ROWS), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		for (const row of rows)
			expect(sha256(readFileSync(join(root, row.record), "utf8"))).toBe(
				row.record_sha256,
			);
	});

	test("the runs cover fresh and fixture homes with sessions off and on, and repeat one configuration", () => {
		const rows = readFileSync(join(root, GRN_ROWS), "utf8")
			.trim()
			.split("\n")
			.map((l) => JSON.parse(l));
		const plain = rows.filter((r) => r.config.length === 0);
		for (const fixture of ["fresh", "current"])
			for (const sessions of [false, true])
				expect(
					plain.some(
						(r) => r.fixture === fixture && r.persistent_sessions === sessions,
					),
				).toBe(true);
		const record = JSON.parse(
			readFileSync(join(root, RECONCILE_RECORD), "utf8"),
		);
		expect(record.variance.length).toBeGreaterThan(0);
	});

	test("an injected unmatched path, preference key or keychain item fails the reconciliation", () => {
		const rules = [
			...prefRules(),
			...locationRules(),
			...rwsRules(),
			...EXEMPTIONS,
		];
		const item = (kind: "file" | "pref" | "keychain", key: string) => ({
			kind,
			key,
			change: "added",
			runs: ["x"],
			in_control: false,
		});
		const known = [
			item(
				"file",
				"$HOME/Library/Application Support/com.yenchat.yen/config.yen",
			),
			item("file", "$DARWIN_USER/C/com.yenchat.yen/com.apple.metal"),
			item("file", "$DARWIN_USER/T/yen-detect-501.env"),
			item("file", "$DARWIN_USER/T/yen-ide-detect-1-1.XXXXXX.env"),
			item("file", "$HOME/.local"),
			item("file", "$HOME/.zsh_history"),
		];
		const base = reconcile(known, rules).findings.filter(
			(f) => !f.endsWith("matches no written item"),
		);
		expect(base).toEqual([]);
		for (const injected of [
			item("file", "$HOME/.config/yen/new-state.json"),
			item("pref", "user~com.yenchat.yen com.yenchat.yen.inventedKey"),
			item("keychain", "genp|com.yenchat.yen.invented|account"),
			item(
				"file",
				"$HOME/Library/Preferences/com.apple.dt.CommandLineTools.plist.yen",
			),
		]) {
			const out = reconcile([...known, injected], rules).findings;
			expect(out).toContain(`unmatched ${injected.kind} ${injected.key}`);
		}
		// Two rules for one item are a finding too, not a silent first match.
		const doubled = reconcile(known, [
			...rules,
			{ id: "RWS-dup", kind: "file", pattern: /^\$HOME\/\.zsh_history$/ },
		]).findings;
		expect(
			doubled.some((f) => f.startsWith("ambiguous file $HOME/.zsh_history")),
		).toBe(true);
	});

	test("every committed guest file passes the privacy check, and a planted name fails it", () => {
		const ctx = { privacy: machinePrivacyContext(), forbid: ["guest-host-a"] };
		const files = committed();
		expect(files.length).toBeGreaterThanOrEqual(8);
		for (const path of files)
			expect(
				privateTokenFindings(readFileSync(join(root, path), "utf8"), ctx),
			).toEqual([]);
		const planted = readFileSync(join(root, RWS_ROWS), "utf8").replace(
			"$HOME",
			"/Users/guest-host-a",
		);
		expect(privateTokenFindings(planted, ctx).length).toBeGreaterThan(0);
	});
});

describe("fixture coverage fills", () => {
	test("each phase2 or partial entry has a fill, and a claimed rule that matched nothing fails", () => {
		const root = process.cwd();
		const matched = new Map<string, unknown[]>(
			Object.values(COVERAGE_FILLS)
				.map((f) => f.shown_by)
				.filter((id): id is string => id !== null)
				.map((id) => [id, [{}]]),
		);
		expect(coverageFills(root, matched).findings).toEqual([]);
		expect(
			coverageFills(root, new Map()).findings.some((f) =>
				f.includes("matched nothing"),
			),
		).toBe(true);
		const saved = COVERAGE_FILLS["UPS-system.grants"];
		Reflect.deleteProperty(COVERAGE_FILLS, "UPS-system.grants");
		try {
			expect(coverageFills(root, matched).findings).toContain(
				"no coverage fill for UPS-system.grants",
			);
		} finally {
			if (saved) COVERAGE_FILLS["UPS-system.grants"] = saved;
		}
	});
});

// The reaper run stopped at "guest script exited 1:" with nothing after it: the
// script had printed its reason on standard output, and the error named only
// the error stream.
describe("the error of a failed guest script", () => {
	test("names the end of the script's output beside its error stream", async () => {
		const lib = (await import("../scripts/rebuild/lib/guest-remote")) as Record<
			string,
			unknown
		>;
		const message = lib.guestExitMessage as
			| ((status: number | null, stderr: string, stdout: string) => string)
			| undefined;
		expect(typeof message).toBe("function");
		if (!message) return;
		expect(message(1, "", "app_running=yes\n")).toBe(
			"guest script exited 1:  | output: app_running=yes",
		);
		expect(message(2, "rm: no such file\n", "")).toBe(
			"guest script exited 2: rm: no such file",
		);
		const long = `${"x".repeat(5000)}\nlast=1\n`;
		const cut = message(1, "", long);
		expect(cut.endsWith("last=1")).toBe(true);
		expect(cut.length).toBeLessThan(700);
	});
});
