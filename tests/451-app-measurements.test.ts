// The two measurement runners take an app path (`80-app-size.ts`,
// `83-app-runtime.ts`) and write one run file each: every run's values, the
// host load beside it and the run count. They replay no reference and hold no
// budget; the numbers of 1.313 are one committed record to compare with.
// Nothing here launches an app.

import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appSizes } from "../scripts/rebuild/80-app-size";
import {
	measuredApp,
	onlyCopyProblem,
	promptLatency,
	RUNTIME_CONFIG,
	runtimeOpenEnv,
	wakeupRate,
	writeRuntimeConfig,
	ZSHRC,
} from "../scripts/rebuild/83-app-runtime";
import {
	DISK_FLOOR_EXIT,
	DISK_WATCHDOG,
} from "../scripts/rebuild/lib/disk-guard";
import {
	type Fixture,
	makeFixture,
} from "../scripts/rebuild/lib/fixture-shell";
import {
	fixtureEnvironment,
	sharedMacTemplate,
} from "../scripts/rebuild/lib/isolated-launch";
import {
	limiterFrom,
	type MeasuredRun,
	parseOptions,
	runFile,
	summaryOf,
} from "../scripts/rebuild/lib/measure";
import {
	appCommandScript,
	SPLITS,
} from "../scripts/rebuild/lib/run-guard-script";

const root = join(import.meta.dir, "..");
const scratch = mkdtempSync(join(tmpdir(), "yen-451-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function put(path: string, bytes: number | string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, typeof bytes === "string" ? bytes : "x".repeat(bytes));
}

/** A bundle with an Info.plist that names its executable and identifier. */
function bundle(name: string, executable: string, identifier: string): string {
	const app = join(scratch, name);
	put(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>CFBundleExecutable</key><string>${executable}</string><key>CFBundleIdentifier</key><string>${identifier}</string><key>CFBundleShortVersionString</key><string>9.9</string></dict></plist>\n`,
	);
	put(join(app, "Contents/MacOS", executable), 1000);
	return app;
}

describe("the size runner", () => {
	test("sums an app with bundled tools, each tool and the app without them", () => {
		const app = bundle("Tools.app", "yen", "com.yenchat.yen");
		put(join(app, "Contents/Frameworks/F.framework/F"), 200);
		put(join(app, "Contents/PlugIns/P.plugin/P"), 30);
		put(join(app, "Contents/Resources/terminfo"), 4);
		put(join(app, "Contents/Resources/bin/yen"), 5);
		put(join(app, "Contents/Resources/bin/zmx"), 7);
		const plist = readFileSync(join(app, "Contents/Info.plist")).length;
		expect(appSizes(app)).toEqual({
			"size-app": 1000 + 200 + 30 + 4 + 5 + 7 + plist,
			"size-app-executable": 1000,
			"size-app-without-tools": 1000 + 200 + 30 + 4 + plist,
			"size-frameworks": 200,
			"size-plugins": 30,
			"size-resources-other": 4,
			"size-tool-yen": 5,
			"size-tool-zmx": 7,
		});
	});

	test("measures an app that bundles no tools, plug-ins or frameworks", () => {
		const app = bundle("Plain.app", "ghostty", "com.mitchellh.ghostty");
		put(join(app, "Contents/Resources/terminfo"), 4);
		const sizes = appSizes(app);
		expect(sizes["size-frameworks"]).toBe(0);
		expect(sizes["size-plugins"]).toBe(0);
		expect(sizes["size-app"]).toBe(sizes["size-app-without-tools"] as number);
	});

	test("a path that is not an app bundle is refused", () => {
		mkdirSync(join(scratch, "Empty.app"), { recursive: true });
		expect(() => appSizes(join(scratch, "Empty.app"))).toThrow(
			"has no Contents/Info.plist",
		);
	});
});

const run = (index: number, value: number, reported = true): MeasuredRun => ({
	index,
	reported,
	load_before: [index + 1, 1, 1],
	load_after: [index + 2, 1, 1],
	values: { metric: value },
	receipt: "",
});

describe("a run file", () => {
	test("holds every run with its load, the run count, and the median and range of the reported runs", () => {
		const runs = [run(0, 900, false), run(1, 3), run(2, 1), run(3, 2)];
		const file = runFile({
			kind: "runtime",
			script: "scripts/rebuild/83-app-runtime.ts",
			app: bundle("Run.app", "yen", "com.yenchat.yen"),
			smoke: false,
			runs,
			limiters: {},
			notes: [],
		});
		expect(file.runs).toEqual(runs);
		expect(file.summary).toEqual({
			metric: { median: 2, range: [1, 3], runs: 3 },
		});
		expect(file.host_load).toEqual({ one_minute_max: 5, one_minute_min: 2 });
		expect(file.app).toMatchObject({
			executable: "yen",
			identifier: "com.yenchat.yen",
			version: "9.9",
		});
		expect(JSON.stringify(file)).not.toContain(scratch);
	});

	test("a value that one reported run lacks fails", () => {
		const short = { ...run(2, 1), values: {} };
		expect(() => summaryOf([run(1, 1), short])).toThrow("metric");
		expect(() => summaryOf([run(0, 1, false)])).toThrow("no reported run");
	});

	test("a measured run needs five runs, and a smoke run says so in the file", () => {
		expect(() => parseOptions(["--runs", "4"], "/w")).toThrow("--runs 5");
		expect(parseOptions(["--runs", "1", "--smoke"], "/w").smoke).toBe(true);
	});

	test("a limiter names the step's own process, never another program on the host", () => {
		const summary = {
			samples: 10,
			seconds: 10,
			cpu_percent_mean: 300,
			cpu_percent_peak: 400,
			cores: 18,
			top: [
				{ command: "btop", cpu_percent_mean: 99 },
				{ command: "zsh", cpu_percent_mean: 60 },
			],
			disk_mb_per_s_mean: 5,
			disk_mb_per_s_peak: 9,
		};
		const own = limiterFrom(summary, ["zsh"]);
		expect(own.limiter).toContain("zsh");
		expect(own.limiter + own.evidence).not.toContain("btop");
	});
});

describe("the runtime runner's app", () => {
	test("a YEN app runs as the verify copy and a stock Ghostty as itself", () => {
		expect(measuredApp(bundle("Y.app", "yen", "com.yenchat.yen"))).toEqual({
			process: "yenverify",
			domain: "com.yenchat.yenverify",
			copy: "verify",
		});
		expect(
			measuredApp(bundle("G.app", "ghostty", "com.mitchellh.ghostty")),
		).toEqual({
			process: "ghostty",
			domain: "com.mitchellh.ghostty",
			copy: "as-is",
		});
	});

	test("any other app is refused", () => {
		expect(() =>
			measuredApp(bundle("O.app", "other", "com.example.other")),
		).toThrow("neither a YEN app nor a stock Ghostty");
	});

	test("the key step refuses when another copy of the app runs", () => {
		expect(onlyCopyProblem("ghostty", 4242, [4242])).toBe("");
		expect(onlyCopyProblem("ghostty", 4242, [4242, 5151])).toContain("5151");
		expect(onlyCopyProblem("ghostty", 4242, [])).toContain("none");
	});
});

describe("the first prompt, the idle wakeups and the panes", () => {
	test("the fixture shell stamps its first prompt, and a later pane only checks in", async () => {
		const out = mkdtempSync(join(scratch, "shell-"));
		writeFileSync(join(out, ".zshrc"), ZSHRC);
		const shell = () =>
			Bun.spawn(["/bin/zsh", "-f", "-c", `. ${out}/.zshrc; _bud_run`], {
				env: {
					BUD_KEYS: "0",
					BUD_OUT: out,
					BUD_SCROLL_FILE: "/dev/null",
					BUD_SCROLL_REPEAT: "1",
					ZDOTDIR: out,
				},
				stdout: "ignore",
			});
		const before = Date.now();
		const first = shell();
		while (!existsSync(join(out, "done"))) {
			if (Date.now() - before > 10_000) throw new Error("no first shell");
			await Bun.sleep(20);
		}
		first.kill();
		const stamp = readFileSync(join(out, "prompt.txt"), "utf8");
		const started = (before - 5) * 1000;
		expect(promptLatency(stamp, started)).toBeGreaterThan(0);
		expect(promptLatency(stamp, started)).toBeLessThan(10_000);
		const later = shell();
		expect(await later.exited).toBe(0);
		expect(existsSync(join(out, `pane-${later.pid}`))).toBe(true);
		expect(readFileSync(join(out, "prompt.txt"), "utf8")).toBe(stamp);
	}, 20_000);

	test("a prompt before the process start, or no stamp, fails", () => {
		expect(() => promptLatency("10.0", 11_000_000)).toThrow("first prompt");
		expect(() => promptLatency("", 0)).toThrow("first prompt");
	});

	test("the wakeup rate is the counter's difference over the window", () => {
		expect(wakeupRate("wakeups=100\n", "wakeups=160\n", 30)).toBe(2);
		expect(() => wakeupRate("", "wakeups=1\n", 30)).toThrow("wakeups");
		expect(() => wakeupRate("wakeups=9\n", "wakeups=1\n", 30)).toThrow(
			"wakeups",
		);
	});

	test("the splits make 10 panes, each through the guarded copy", () => {
		expect(SPLITS.length).toBe(9);
		const target = { pid: 4242, bundle: "/tmp/w/Measured.app" };
		for (const split of SPLITS)
			expect(appCommandScript(target, split)).toMatch(
				/ then split terminal \d of window 1 direction (right|down)$/,
			);
	});
});

describe("the runtime runner's launch isolation", () => {
	const template = sharedMacTemplate(root);
	const extras = { BUD_OUT: "", BUD_KEYS: "40", YEN_P1_RUN: "token" };

	function withFixture(body: (fixture: Fixture) => void): void {
		const fixture = makeFixture();
		try {
			writeRuntimeConfig(template, fixture.home);
			body(fixture);
		} finally {
			rmSync(fixture.home, { recursive: true, force: true });
		}
	}

	test("both apps read the same config inside the fixture home", () => {
		withFixture((fixture) => {
			const env = fixtureEnvironment(template, fixture.home);
			const stock = join(env.XDG_CONFIG_HOME as string, "ghostty/config");
			for (const path of [env.YEN_CONFIG_PATH as string, stock]) {
				expect(path.startsWith(`${fixture.home}/`)).toBe(true);
				expect(readFileSync(path, "utf8")).toBe(RUNTIME_CONFIG);
			}
		});
	});

	test("a launch carries every listed variable inside the fixture home", () => {
		withFixture((fixture) => {
			const args = runtimeOpenEnv(template, fixture, {
				...extras,
				BUD_OUT: fixture.out,
			});
			const env = new Map(
				args
					.filter((a) => a !== "--env")
					.map((a) => [
						a.slice(0, a.indexOf("=")),
						a.slice(a.indexOf("=") + 1),
					]),
			);
			expect(Object.keys(template).length).toBeGreaterThan(0);
			for (const name of Object.keys(template)) {
				const value = env.get(name) as string;
				expect(
					value === fixture.home || value.startsWith(`${fixture.home}/`),
				).toBe(true);
			}
			expect(env.get("YEN_P1_RUN")).toBe("token");
		});
	});

	test("a home outside the fixture folder is refused", () => {
		withFixture((fixture) => {
			expect(() =>
				runtimeOpenEnv(template, { ...fixture, home: "/Users/dev" }, extras),
			).toThrow("is not a fixture home");
		});
	});

	test("one variable overridden to a path outside is refused", () => {
		withFixture((fixture) => {
			expect(() =>
				runtimeOpenEnv(template, fixture, {
					...extras,
					XDG_CACHE_HOME: "/Users/dev/Library/Caches",
				}),
			).toThrow("XDG_CACHE_HOME points outside the fixture home");
		});
	});

	test("a missing config, or one that leaves the update check on, is refused", () => {
		withFixture((fixture) => {
			const config = fixtureEnvironment(template, fixture.home)
				.YEN_CONFIG_PATH as string;
			writeFileSync(config, "window-save-state = never\n");
			expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
				"auto-update = off",
			);
			rmSync(config);
			expect(() => runtimeOpenEnv(template, fixture, extras)).toThrow(
				"YEN_CONFIG_PATH names no file",
			);
		});
	});
});

describe("the disk watchdog of a long build", () => {
	test("stops a step below the floor and passes the status of one above it", () => {
		const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: "/usr/bin:/bin" };
		const watch = (floorKb: number, ...cmd: string[]) =>
			spawnSync(
				"/bin/bash",
				["-c", DISK_WATCHDOG, "watchdog", String(floorKb), ...cmd],
				{ env, encoding: "utf8" },
			);
		const started = Date.now();
		const stopped = watch(Number.MAX_SAFE_INTEGER, "/bin/sleep", "30");
		expect(stopped.status).toBe(DISK_FLOOR_EXIT);
		expect(stopped.stderr).toContain("DISK_FLOOR");
		expect(Date.now() - started).toBeLessThan(10000);
		expect(watch(1, "/bin/sh", "-c", "exit 3").status).toBe(3);
		expect(watch(1, "/usr/bin/true").status).toBe(0);
	});
});

describe("the numbers of 1.313", () => {
	test("the record holds sizes and runtime rows, each with its run count and a median inside its range", () => {
		const path = join(root, "rebuild/measurements/1.313.json");
		expect(existsSync(path)).toBe(true);
		const record = JSON.parse(readFileSync(path, "utf8")) as {
			release: { dmg_sha256: string; version: string };
			metrics: Record<
				string,
				{ median: number; range: [number, number]; runs: number; unit: string }
			>;
		};
		const reference = JSON.parse(
			readFileSync(join(root, "rebuild/reference.json"), "utf8"),
		) as { release: { sha256: string } };
		expect(record.release.version).toBe("1.313");
		expect(record.release.dmg_sha256).toBe(reference.release.sha256);
		for (const key of [
			"size-app",
			"size-dmg",
			"launch-first-window",
			"memory-after-workload",
			"idle-cpu",
		])
			expect(Object.keys(record.metrics)).toContain(key);
		for (const [key, m] of Object.entries(record.metrics)) {
			expect(m.runs, key).toBeGreaterThan(0);
			expect(m.unit.length, key).toBeGreaterThan(0);
			expect(m.median, key).toBeGreaterThanOrEqual(m.range[0]);
			expect(m.median, key).toBeLessThanOrEqual(m.range[1]);
		}
	});
});
