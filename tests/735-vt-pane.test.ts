import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	appendFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	forkDeadlock,
	paneGroups,
	paneInventory,
	paneTestNames,
	verifyControl,
	verifyDeadlock,
	verifyFolders,
	verifyPair,
	verifySuite,
	watched,
} from "../scripts/rebuild/133-vt-pane";
import { callsAfterFork } from "../scripts/rebuild/lib/fork-calls";

const widening = "issue15462PreservesLongCellsWhenWideningWithoutReflow";
const processes = [
	"shortChildrenReportExitAndDrainOutput",
	"exitStatusIsReported",
];
const cases = [
	...Array.from({ length: 107 }, (_, index) => `pane${index}`),
	widening,
	...processes,
];
const validation =
	"2026-01-01 10:00:00.000 swiftpm-testing-helper[1:2] Metal API Validation Enabled";
const passed = (name: string) => `✔ Test ${name}() passed after 0.1 seconds.`;
const total = (count: number) =>
	`✔ Test run with ${count} tests in 24 suites passed after 1 second.`;
/** The logs of a run in 3 parts, which hold both intentional skips. */
const parts = {
	children: [...processes.map(passed), total(2)].join("\n"),
	early: [
		validation,
		...cases.slice(0, 50).map(passed),
		"➜ Test negativeControlBypassingTheQueueRaces() skipped.",
		total(51),
	].join("\n"),
	late: [
		validation,
		...cases.slice(50, 108).map(passed),
		"➜ Test negativeControlClosingAMonitoredDescriptorTraps() skipped.",
		total(59),
	].join("\n"),
};
type Part = keyof typeof parts;
const changed = (part: Part, from: string, to: string) => {
	expect(parts[part]).toContain(from);
	return { ...parts, [part]: parts[part].replace(from, to) };
};

test("pane receipt accounts for every regular test and both intentional skips", () => {
	verifySuite(parts, cases, processes);
	for (const broken of [
		changed("early", "pane1()", "pane2()"),
		changed("early", "pane0() passed", "pane0() skipped"),
		changed(
			"late",
			"negativeControlClosingAMonitoredDescriptorTraps",
			"unexpected",
		),
		changed("late", "59 tests", "58 tests"),
		changed("late", total(59), ""),
		changed("late", total(59), `${total(59)}\n${total(59)}`),
		changed("early", total(51), "WARNING: ThreadSanitizer: data race"),
		changed("early", total(51), `${total(51)}\nWARNING: ThreadSanitizer: x`),
		changed("late", total(59), `${total(59)}\n✘ Test a() recorded an issue`),
	])
		expect(() => verifySuite(broken, cases, processes)).toThrow();
	expect(() => verifySuite(parts, cases.slice(1), processes)).toThrow();
	expect(() => verifySuite(parts, [], processes)).toThrow();
	expect(() => verifySuite(parts, cases, [])).toThrow();
});

test("each test runs in exactly one part", () => {
	const twice = changed("late", total(59), `${passed("pane0")}\n${total(60)}`);
	expect(() => verifySuite(twice, cases, processes)).toThrow();
	const lost = {
		...parts,
		early: parts.early
			.replace(`${passed("pane0")}\n`, "")
			.replace("51 tests", "50 tests"),
	};
	expect(() => verifySuite(lost, cases, processes)).toThrow();
	for (const part of Object.keys(parts) as Part[])
		expect(() =>
			verifySuite({ ...parts, [part]: "" }, cases, processes),
		).toThrow();
});

test("Metal checks the draws of each part that draws", () => {
	for (const part of ["early", "late"] as const)
		expect(() =>
			verifySuite(changed(part, validation, ""), cases, processes),
		).toThrow(`Metal did not check the draws of ${part}`);
});

test("the process tests run apart from every other test", () => {
	const swapped = {
		...parts,
		children: parts.children.replace("exitStatusIsReported", "pane10"),
		early: parts.early.replace("pane10()", "exitStatusIsReported()"),
	};
	expect(() => verifySuite(swapped, cases, processes)).toThrow();
	const extra = changed(
		"children",
		total(2),
		`➜ Test unexpected() skipped.\n${total(3)}`,
	);
	expect(() => verifySuite(extra, cases, processes)).toThrow();
});

test("a test with arguments counts once, by its name", () => {
	const line = "✔ Test pane0() passed";
	const withCases = changed(
		"early",
		line,
		"✔ Test pane0(_:to:) with 4 test cases passed",
	);
	verifySuite(withCases, cases, processes);
	expect(() => verifySuite(withCases, cases.slice(1), processes)).toThrow();
	expect(() =>
		verifySuite(
			changed("early", line, "✘ Test pane0(_:to:) with 4 test cases failed"),
			cases,
			processes,
		),
	).toThrow();
});

test("each suite belongs to one group, and the last group takes what is left", () => {
	const groups = Object.entries(paneGroups());
	const takes = (id: string) =>
		groups
			.filter(([, flags]) => {
				const values = (flag: string) =>
					flags.filter((_, index) => flags[index - 1] === flag);
				const matches = (pattern: string) => new RegExp(pattern).test(id);
				const filters = values("--filter");
				return (
					(!filters.length || filters.some(matches)) &&
					!values("--skip").some(matches)
				);
			})
			.map(([name]) => name);
	const suites = [
		...new Bun.Glob("**/*.swift").scanSync(
			join(import.meta.dir, "../yen-vt/Tests"),
		),
	].map((file) => file.replace(/^.*\/|\.swift$/g, ""));
	expect(suites.length).toBeGreaterThan(100);
	const owners = suites.map((suite) => takes(`YenVTTests.${suite}/works()`));
	expect(owners.filter((owner) => owner.length !== 1)).toEqual([]);
	expect(new Set(owners.flat()).size).toBe(groups.length);
	expect(takes("YenVTTests.ProcessTests/works()")).toEqual(["children"]);
	expect(takes("YenVTTests.ConfigurationBoundsTests/works()")).toEqual([
		"bounds",
	]);
	const last = groups.at(-1)?.[0] ?? "";
	expect(takes("YenVTTests._NewTests/works()")).toEqual([last]);
	expect(takes("YenVTTests.works()")).toEqual([last]);
});

test("the inventory names each pane test or refuses the source", () => {
	const source = `
    @Test func plain() {}
    @MainActor @Test func onMain() {}
    @Test(arguments: [("", 0), (";1", 1)])
    func pairs(_ text: String, _ code: Int) {}
    @Test(arguments: [
        "a",
        "b",
    ]) func lines(_ text: String) {}
    @Test(.enabled(if: ProcessInfo.processInfo.environment["YEN_VT_TSAN_NEGATIVE"] == "1"))
    func negativeControlBypassingTheQueueRaces() {}
    @Test(.enabled(if: NSScreen.main != nil && isAwake(CGMainDisplayID()), "The display sleeps"))
    func drawn() {}
`;
	expect(paneTestNames(source)).toEqual([
		...["plain", "onMain", "pairs", "lines", "drawn"],
	]);
	for (const unknown of [
		"@Test(.disabled()) func hidden() {}",
		'@Test("A title") func titled() {}',
		"@Test(arguments: [1]) @MainActor func marked(_ value: Int) {}",
	])
		expect(() => paneTestNames(`${source}\n${unknown}`)).toThrow();
});

describe("the inventory of a package", () => {
	let folder: string;
	const put = (file: string, ...names: string[]) =>
		writeFileSync(
			join(folder, "Tests/YenVTTests", file),
			names.map((name) => `    @Test func ${name}() {}\n`).join(""),
		);
	beforeEach(() => {
		folder = mkdtempSync(join(tmpdir(), "yen-735-inventory-"));
		mkdirSync(join(folder, "Tests/YenVTTests"), { recursive: true });
		put("ProcessTests.swift", "ends");
		put("OneTests.swift", "draws", "scrolls");
	});
	afterEach(() => rmSync(folder, { recursive: true, force: true }));

	test("holds each test, and the process tests apart", () => {
		const { expected, processes } = paneInventory(folder);
		expect(expected.sort()).toEqual(["draws", "ends", "scrolls"]);
		expect(processes).toEqual(["ends"]);
	});

	test("refuses a name that two files use, and names both", () => {
		put("OtherTests.swift", "scrolls");
		const both =
			/scrolls: (?=.*YenVTTests\/OneTests\.swift)(?=.*YenVTTests\/OtherTests\.swift)/;
		expect(() => paneInventory(folder)).toThrow(both);
		put("OtherTests.swift", "zooms", "zooms");
		expect(() => paneInventory(folder)).toThrow("zooms");
	});

	test("refuses a package without tests", () => {
		rmSync(join(folder, "Tests"), { recursive: true });
		expect(() => paneInventory(folder)).toThrow();
	});
});

test("the pane tests of this tree have different names", () => {
	const { expected } = paneInventory(join(import.meta.dir, "../yen-vt"));
	expect(new Set(expected).size).toBe(expected.length);
	expect(expected).toContain(widening);
});

test("a test that its condition skips fails the run", () => {
	const skipped = changed(
		"early",
		"✔ Test pane0() passed",
		"➜ Test pane0() skipped",
	);
	expect(() => verifySuite(skipped, cases, processes)).toThrow();
});

test("an unrelated test cannot replace the issue 15462 stream", () => {
	const substitute = cases.map((name) => (name === widening ? "other" : name));
	expect(() =>
		verifySuite(changed("late", widening, "other"), substitute, processes),
	).toThrow();
});

test("a failed subprocess alone cannot certify the pane controls", () => {
	const strict =
		"◇ Test negativeControlClosingAMonitoredDescriptorTraps() started.";
	const race = "◇ Test negativeControlBypassingTheQueueRaces() started.";
	const trap =
		"error: Process 'YenVTTests' exited with unexpected signal code 5";
	const pass =
		"✔ Test negativeControlBypassingTheQueueRaces() passed after 1 second.";
	const complete = "✔ Test run with 1 test in 1 suite passed after 1 second.";
	const report = [
		race,
		"WARNING: ThreadSanitizer: Swift access race (pid=42)",
		"SUMMARY: ThreadSanitizer: Swift access race in YenVT.EffectContext.saw(Swift.String)",
		pass,
		complete,
		"ThreadSanitizer: reported 1 warnings",
	].join("\n");
	const closing = "VT control closing registered descriptor";
	const trapped = [trap, strict, closing].join("\n");
	verifyControl("strict", 1, trapped);
	verifyControl("tsan", 1, report);
	const twice = [
		race,
		"WARNING: ThreadSanitizer: Swift access race (pid=42)",
		"SUMMARY: ThreadSanitizer: Swift access race Effects.swift in EffectContext.saw(_:)",
		"WARNING: ThreadSanitizer: Swift access race (pid=42)",
		"    #5 Foundationerror: Process 'YenVTTests' exited with unexpected signal code 6",
		"SUMMARY: ThreadSanitizer: Swift access race Effects.swift in EffectContext.saw(_:)",
		pass,
		complete,
		"ThreadSanitizer: reported 2 warnings",
	].join("\n");
	verifyControl("tsan", 1, twice);
	for (const status of [0, null, 124]) {
		expect(() => verifyControl("strict", status, trapped)).toThrow();
		expect(() => verifyControl("tsan", status, report)).toThrow();
	}
	for (const bad of [
		trap,
		strict,
		trapped.replace("5", "6"),
		trapped.replace(closing, ""),
		`${trapped}\nVT control survived descriptor close`,
		`${trapped}\n${race}`,
		`${trapped}\n✔ Test other() passed`,
	]) {
		expect(() => verifyControl("strict", 1, bad)).toThrow();
	}
	for (const bad of [
		race,
		report.replace(race, strict),
		report.replace("EffectContext.saw", "Other.run"),
		report.replace("WARNING:", ""),
		report.replace("reported 1", "reported 2"),
		twice.replace("code 6", "code 11"),
		twice.replace("code 6", "code 60"),
		twice.replace("EffectContext.saw", "Other.run"),
		twice.replace(complete, ""),
		report.replace(pass, ""),
		report.replace(complete, ""),
		`${report}\nlibc++abi: terminating due to uncaught exception of type NSException`,
		`${report}\n➜ Test other() skipped.`,
	]) {
		expect(() => verifyControl("tsan", 1, bad)).toThrow();
	}
});

test("pane acceptance needs different modes with identical inputs and compiled files", () => {
	const strict = {
		mode: "strict" as const,
		inputs: "a".repeat(64),
		compiled: { "Tests/fixture.swift": "b".repeat(64) },
	};
	const tsan = { ...strict, mode: "tsan" as const };
	verifyPair(strict, tsan);
	for (const other of [
		strict,
		{ ...tsan, inputs: "c".repeat(64) },
		{ ...tsan, compiled: {} },
		{ ...tsan, compiled: { "Tests/fixture.swift": "d".repeat(64) } },
	]) {
		expect(() => verifyPair(strict, other)).toThrow();
	}
});

describe("two finished runs in their folders", () => {
	const sha = (text: string) => createHash("sha256").update(text).digest("hex");
	const tree = {
		files: { "Package.swift": "a".repeat(64) },
		runner: { "scripts/rebuild/133-vt-pane.ts": "b".repeat(64) },
	};
	const inputs = JSON.stringify({ version: "1.1.0", ...tree });
	let dir = "";
	const folder = (mode: string, change: object = {}) => {
		const root = join(dir, mode);
		mkdirSync(root);
		const logs = {
			"swift.log": `${mode} suite`,
			"control.log": `${mode} control`,
		};
		for (const [name, text] of Object.entries(logs))
			writeFileSync(join(root, name), text);
		writeFileSync(join(root, "pane-inputs.json"), inputs);
		writeFileSync(
			join(root, "pane-verified.json"),
			JSON.stringify({
				mode,
				passed: 707,
				inputs: sha(inputs),
				compiled: { "Package.swift": "a".repeat(64) },
				logs: {
					"swift.log": sha(logs["swift.log"]),
					"control.log": sha(logs["control.log"]),
				},
				...change,
			}),
		);
		return root;
	};
	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "yen-pane-pair-"));
	});
	afterEach(() => rmSync(dir, { recursive: true, force: true }));

	test("pass when both read this tree and kept their records", () => {
		const pair = [folder("strict"), folder("tsan")] as const;
		expect(verifyFolders(...pair, tree)).toBe(sha(inputs));
	});

	test.each([
		"pane-verified.json",
		"pane-inputs.json",
		"swift.log",
		"control.log",
	])("fail without %s of one mode", (name) => {
		const pair = [folder("strict"), folder("tsan")] as const;
		rmSync(join(pair[1], name));
		expect(() => verifyFolders(...pair, tree)).toThrow();
	});

	test("fail when one mode stands in for the other", () => {
		const [strict, tsan] = [folder("strict"), folder("tsan")];
		expect(() => verifyFolders(strict, strict, tree)).toThrow();
		expect(() => verifyFolders(tsan, strict, tree)).toThrow();
	});

	test.each(["pane-inputs.json", "swift.log", "control.log"])(
		"fail after a change of %s",
		(name) => {
			const pair = [folder("strict"), folder("tsan")] as const;
			appendFileSync(join(pair[0], name), " ");
			expect(() => verifyFolders(...pair, tree)).toThrow();
		},
	);

	test("fail when the counts differ or the tree has moved on", () => {
		const pair = [folder("strict"), folder("tsan", { passed: 706 })] as const;
		expect(() => verifyFolders(...pair, tree)).toThrow();
		rmSync(pair[1], { recursive: true });
		const same = [pair[0], folder("tsan")] as const;
		expect(verifyFolders(...same, tree)).toBe(sha(inputs));
		expect(() =>
			verifyFolders(...same, { ...tree, files: { other: "c" } }),
		).toThrow();
	});
});

const ptySource = join(import.meta.dir, "../yen-vt/Sources/YenVTPTY");

function checkChild(files: string[], timeout = 10000) {
	const dir = mkdtempSync(join(tmpdir(), "yen-pty-"));
	try {
		const program = join(dir, "probe");
		const build = spawnSync(
			"/usr/bin/clang",
			[
				"-Wall",
				"-Wextra",
				"-Werror",
				"-I",
				join(ptySource, "include"),
				...files,
				"-o",
				program,
			],
			{ encoding: "utf8" },
		);
		expect(build.status, build.stderr).toBe(0);
		const result = spawnSync(program, [], {
			encoding: "utf8",
			timeout,
		});
		expect(result.status, result.stdout + result.stderr).toBe(0);
		return result.stdout;
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

// The sanitizer build forks in its own way, so the same child is checked in both.
test.skipIf(process.platform !== "darwin").each([
	["", []],
	[" (sanitizer)", ["-fsanitize=thread"]],
])(
	"PTY child keeps its terminal and inherits no files after a limit change%s",
	(_, flags) => {
		const result = checkChild([
			...flags,
			join(ptySource, "yen_vt_pty.c"),
			join(import.meta.dir, "735-vt-pty.c"),
		]);
		expect(result).toContain("PTY child status 0");
	},
	30000,
);

test.skipIf(process.platform !== "darwin")(
	"PTY start in a sanitizer build does not wait for the locks of other libraries",
	() => {
		const result = checkChild(
			[
				"-fsanitize=thread",
				join(ptySource, "yen_vt_pty.c"),
				join(import.meta.dir, "735-vt-pty-fork.c"),
				"-lobjc",
				"-framework",
				"Foundation",
			],
			60000,
		);
		expect(result).toContain("started 50 of 50 on a terminal");
	},
	90000,
);

// Another thread can hold a lock when the process forks, and the child never gets it. So before it
// starts the program the child may use only these, which are system calls or wrap a few of them.
const childCalls = [
	"__error",
	"_exit",
	"chdir",
	"close",
	"login_tty",
	"posix_spawn",
	"read",
	"setrlimit",
	"sigaction",
	"sigprocmask",
	"tcgetattr",
	"tcsetattr",
];

describe.skipIf(process.platform !== "darwin").each([
	["", [], []],
	[
		" (sanitizer)",
		["-fsanitize=thread"],
		["_mach_fork_child", "_pthread_atfork_child_handlers"],
	],
])("the PTY child before it starts the program%s", (_, flags, more) => {
	const file = join(ptySource, "yen_vt_pty.c");
	const source = readFileSync(file, "utf8");
	const calls = (text: string) =>
		callsAfterFork(text, [...flags, "-I", join(ptySource, "include")]);

	test("makes only calls that need no lock", () => {
		expect(calls(source)).toEqual([...childCalls, ...more].sort());
	});

	test.each([
		["at its start", "    close(fd);\n    if (login_tty"],
		["in a condition", "    if (cwd != NULL) (void)chdir(cwd);"],
		["before the child branch", "  int spawn_errno = errno;"],
	])("is refused with an allocation %s", (_, place) => {
		expect(source.split(place)).toHaveLength(2);
		const changed = source.replace(place, `  free(malloc(1));\n${place}`);
		expect(calls(changed)).toContain("malloc");
	});

	test("is refused with an allocation in a function of this file or behind a pointer", () => {
		const helper = source.replace(
			"static struct rlimit file_limit;",
			"static void help(void) { free(malloc(1)); }\nstatic void (*hidden)(void) = help;\n$&",
		);
		const place = "    if (cwd != NULL) (void)chdir(cwd);";
		expect(calls(helper.replace(place, `help();\n${place}`))).toContain(
			"malloc",
		);
		expect(() => calls(helper.replace(place, `hidden();\n${place}`))).toThrow(
			"pointer",
		);
	});
});

// The kernel lets revoke(2) wait until no call uses the terminal, and a program that writes to a full
// one never leaves. Until then no new terminal opens on the whole Mac.
const takesTerminal =
	/\bf?revoke\s*\(|\bDarwin\.f?revoke\b|"f?revoke"|\bSYS_f?revoke\b/;

test("no source of the pane or the app takes a terminal away with revoke", () => {
	const root = join(import.meta.dir, "..");
	const files = ["yen-vt/Sources", "yen-vt/Tests", "yen-terminal/overlays"].map(
		(folder) =>
			[
				...new Bun.Glob("**/*.{swift,c,h,m,mm,zig}").scanSync(
					join(root, folder),
				),
			].map((file) => join(folder, file)),
	);
	for (const each of files) expect(each.length).toBeGreaterThan(10);
	expect(files.flat()).toContain("yen-vt/Sources/YenVTPTY/yen_vt_pty.c");
	expect(
		files
			.flat()
			.filter((file) =>
				takesTerminal.test(readFileSync(join(root, file), "utf8")),
			),
	).toEqual([]);
});

test.each([
	["revoke(path)", true],
	["_ = Darwin.frevoke (master)", true],
	["let end = Darwin.revoke", true],
	['dlsym(handle, "revoke")', true],
	["syscall(SYS_revoke, path)", true],
	["eventMask: [.rename, .revoke],", false],
	["showPermissionRevokedNotice(missing: missing)", false],
	["// vfs_subr.c vn_revoke), so the next pane", false],
])("a call of revoke is known in %s: %p", (line, known) => {
	expect(takesTerminal.test(line)).toBe(known);
});

test.skipIf(process.platform !== "darwin")(
	"PTY setup failure closes the master and reaps the waiting child",
	() => {
		const result = checkChild([join(import.meta.dir, "735-vt-pty-failure.c")]);
		expect(result.match(/closed 1, reaped 1/g)).toHaveLength(2);
	},
	30000,
);

test.skipIf(process.platform !== "darwin")(
	"PTY start leaves a terminal that is not its own before grantpt can hang",
	() => {
		const result = checkChild([join(import.meta.dir, "735-vt-pty-node.c")]);
		expect(result.match(/started 1,/g)).toHaveLength(6);
		expect(result.match(/granted bad 0,/g)).toHaveLength(9);
		expect(result.match(/private 1,/g)).toHaveLength(6);
	},
	30000,
);

// Both samples come from a stopped run. The fork waits for a lock of the system, and the
// thread that holds it waits for the sanitizer: the main thread has the lock of the random
// numbers, or the shader thread has the lock of the locale.
test.each(["random", "locale"])(
	"the sanitizer's deadlock in a fork needs both waits (%s)",
	(lock) => {
		const stacks = readFileSync(
			join(import.meta.dir, `fixtures/fork-${lock}-deadlock.txt`),
			"utf8",
		);
		expect(forkDeadlock(stacks)).toBe(true);
		const without = (frame: string) => {
			const lines = stacks.split("\n");
			const left = lines.filter((line) => !line.includes(frame));
			expect(left.length).toBeLessThan(lines.length);
			return left.join("\n");
		};
		expect(forkDeadlock(without(" wrap_os_unfair_lock_lock "))).toBe(false);
		expect(forkDeadlock(without(" __tsan::SlotLock("))).toBe(false);
		// A lock that some other call waits for is not the fork's.
		expect(forkDeadlock(without("_atfork_prepare "))).toBe(false);
	},
);

describe("a command that the runner watches", () => {
	let folder: string;
	const limits = { look: 1000, limit: 3000 };
	beforeEach(() => {
		folder = mkdtempSync(join(tmpdir(), "yen-735-watched-"));
	});
	afterEach(() => rmSync(folder, { recursive: true, force: true }));
	// A killed process stays in the list until launchd collects it.
	const gone = async () => {
		const end = Date.now() + 5000;
		while (spawnSync("/usr/bin/pgrep", ["-f", folder]).status !== 1) {
			if (Date.now() > end) return false;
			await Bun.sleep(50);
		}
		return true;
	};

	test("is stopped and named when the sanitizer deadlocks in a fork", async () => {
		const program = join(folder, "deadlock");
		const source = join(import.meta.dir, "fixtures/fork-deadlock.c");
		const built = spawnSync(
			"/usr/bin/xcrun",
			["clang", "-fsanitize=thread", source, "-lobjc", "-framework"].concat(
				"Foundation",
				"-o",
				program,
			),
			{ encoding: "utf8" },
		);
		expect(built.stderr).toBe("");
		// The test process is a grandchild of the runner, as under swift test.
		const cmd = ["/bin/sh", "-c", `${program}; exit 0`];
		const beside = watched(["/bin/sleep", "8"], join(folder, "beside"), {
			look: 500,
			limit: 60000,
		});
		const end = await watched(cmd, join(folder, "log"), {
			look: 1000,
			limit: 60000,
		});
		expect(end).toBe("deadlock");
		// What it saw stays, so that a person can check the verdict.
		const stall = readFileSync(join(folder, "log.stall.txt"), "utf8");
		expect(forkDeadlock(stall)).toBe(true);
		// A group that runs beside it goes on to its own end.
		expect(await beside).toBe(0);
		expect(await gone()).toBe(true);
	}, 60000);

	test("fails at its limit, and leaves no process, when it only waits", async () => {
		const log = join(folder, "log");
		const cmd = ["/bin/sh", "-c", `echo started; /usr/bin/tail -f ${log}; :`];
		await expect(watched(cmd, log, limits)).rejects.toThrow(log);
		expect(readFileSync(log, "utf8")).toStartWith("started\n");
		expect(readFileSync(`${log}.stall.txt`, "utf8")).toContain("Call graph:");
		expect(await gone()).toBe(true);
	}, 30000);

	test("goes on when it is slow but not at its limit", async () => {
		const cmd = ["/bin/sleep", "2"];
		const slow = { look: 500, limit: 30000 };
		expect(await watched(cmd, join(folder, "log"), slow)).toBe(0);
	}, 30000);

	test("reports its own exit status", async () => {
		const log = join(folder, "log");
		expect(
			await watched(["/bin/sh", "-c", "echo out; exit 3"], log, limits),
		).toBe(3);
		expect(readFileSync(log, "utf8")).toBe("out\n");
	});

	test("starts again after a deadlock at most twice, and never after a finding", () => {
		verifyDeadlock("part", "✔ Test a() passed", 1);
		verifyDeadlock("part", "✔ Test a() passed", 2);
		expect(() => verifyDeadlock("part", "", 3)).toThrow("again");
		for (const finding of ["WARNING: ThreadSanitizer: x", "recorded an issue"])
			expect(() => verifyDeadlock("part", finding, 1)).toThrow("Findings");
	});
});
