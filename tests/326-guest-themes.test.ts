import { describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	BASE_LINES,
	CHANGE_PL,
	COLOR_KEYS,
	DIGEST_PL,
	expectedOf,
	identifyScript,
	judgeThemes,
	listScript,
	MISSING,
	MISSING_FOR,
	nameKey,
	OVERRIDE,
	PAIR,
	parseItem,
	RENAMED,
	RENAMED_USER_SOURCE,
	SPECIAL_FACTS,
	SWEEP_PL,
	splitCollect,
	sweepLines,
	TH_RUNS,
	type ThemeRecord,
	themeFindings,
	themeSteps,
	toolsScript,
	ZSHRC,
} from "../scripts/rebuild/lib/guest-themes";

// The live half of the bundled theme set (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, the `117-theme-set.ts` paragraph): the step scripts' shapes, the sweep driven against a stand-in
// terminal on a real pty, and the judge on records where the contract holds
// every fact and the control fails every fact for its own reason.

const SHA = "a".repeat(64);
const COMMIT = "abc1234";
const tmp = () => mkdtempSync(join(tmpdir(), "yen-326-"));

describe("the step scripts", () => {
	for (const control of [false, true]) {
		const steps = themeSteps(SHA, control);
		const run = control ? "control" : "contract";

		test(`every ${run} step prints its own name as the marker, last`, () => {
			for (const s of [
				{ name: "th-identify", script: identifyScript() },
				...steps,
			]) {
				const lines = s.script.trim().split("\n");
				expect({ step: s.name, last: lines.at(-1) }).toEqual({
					step: s.name,
					last: `echo "marker=${s.name}"`,
				});
				expect(s.script.match(/marker=/g)?.length).toBe(1);
			}
		});

		test(`every ${run} step parses as sh`, () => {
			const dir = tmp();
			for (const s of [
				{ name: "th-identify", script: identifyScript() },
				...steps,
			]) {
				const f = join(dir, s.name);
				writeFileSync(f, s.script);
				expect({
					step: s.name,
					rc: spawnSync("/bin/sh", ["-n", f]).status,
				}).toEqual({
					step: s.name,
					rc: 0,
				});
			}
		});

		test(`every ${run} step names its reason before a non-zero exit`, () => {
			for (const s of [
				{ name: "th-identify", script: identifyScript() },
				...steps,
			]) {
				expect(s.script).not.toMatch(/^set -e/m);
				// The shell's own exits: not the programs a heredoc writes, and
				// not a quoted `perl -e` text, whose failure the shell catches.
				const shell = s.script
					.replace(/<<'YEN_TH_FILE'[^\n]*\n[\s\S]*?\nYEN_TH_FILE/g, "")
					.replace(/'[^'\n]*'/g, "''");
				const exits = shell.match(/\bexit [1-9]/g)?.length ?? 0;
				const stops =
					shell.match(/^stop\(\) \{ echo "stopped=\$1"; exit 1; \}$/gm)
						?.length ?? 0;
				expect({ step: s.name, exits }).toEqual({ step: s.name, exits: stops });
			}
		});
	}

	test("the steps run in the order the queue lists, with limits above what each is expected to take", () => {
		const steps = themeSteps(SHA, false);
		expect(steps.map((s) => s.name)).toEqual([
			"th-tools",
			"th-app",
			"th-user",
			"th-validate",
			"th-launch",
			"th-sweep",
			"th-end",
			"th-collect",
		]);
		for (const s of steps) expect(s.seconds).toBeGreaterThan(s.expect);
	});

	test("the tools step writes only the clone's files, and the zsh files parse", () => {
		const dir = tmp();
		writeFileSync(join(dir, "zshrc"), ZSHRC);
		writeFileSync(join(dir, "lines"), sweepLines(false).join("\n"));
		expect(spawnSync("/bin/zsh", ["-n", join(dir, "zshrc")]).status).toBe(0);
		expect(spawnSync("/bin/zsh", ["-n", join(dir, "lines")]).status).toBe(0);
		expect(toolsScript(false)).not.toContain("tccutil");
		for (const control of [false, true])
			for (const s of themeSteps(SHA, control))
				expect(s.script).not.toMatch(
					/\b(?:pkill|killall|sudo|tccutil|osascript)\b|pgrep -f/,
				);
	});

	test("the Perl programs compile", () => {
		for (const pl of [SWEEP_PL, DIGEST_PL, CHANGE_PL])
			expect(spawnSync("perl", ["-c", "-e", pl]).status).toBe(0);
	});

	test("the change program alters exactly one byte, in the background line", () => {
		const dir = tmp();
		const src = join(dir, "a");
		writeFileSync(
			src,
			"palette = 0=#000000\nbackground = #123450\nforeground = #ffffff\n",
		);
		expect(
			spawnSync("perl", ["-e", CHANGE_PL, src, join(dir, "b")]).status,
		).toBe(0);
		const a = readFileSync(src);
		const b = readFileSync(join(dir, "b"));
		expect(a.length).toBe(b.length);
		expect([...a].filter((x, i) => x !== b[i]).length).toBe(1);
		expect(b.toString()).toContain("background = #123451");
	});
});

// ---- a stand-in terminal ----

const hex = (seed: string, i: number) =>
	createHash("sha256").update(`${seed}:${i}`).digest("hex").slice(0, 6);

/** A theme file of the shape upstream ships, with colors derived from its name. */
function themeText(seed: string, keys = COLOR_KEYS): string {
	return keys
		.map((k, i) =>
			k === "bg"
				? `background = #${hex(seed, i)}`
				: k === "fg"
					? `foreground = #${hex(seed, i)}`
					: `palette = ${k.slice(1)}=#${hex(seed, i)}`,
		)
		.join("\n");
}

const DEFAULTS: Record<string, string> = Object.fromEntries([
	...COLOR_KEYS.map((k, i) => [k, hex("engine-default", i)]),
	["p255", "eeeeee"],
]);

function parseTheme(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const m = /^\s*([^=]+?)\s*=\s*(.*?)\s*$/.exec(line);
		if (!m) continue;
		const [, k, val] = m as unknown as [string, string, string];
		if (k === "background") out.bg = val.replace("#", "").toLowerCase();
		if (k === "foreground") out.fg = val.replace("#", "").toLowerCase();
		const p = /^(\d+)=#?([0-9a-fA-F]{6})$/.exec(val);
		if (k === "palette" && p) out[`p${p[1]}`] = (p[2] as string).toLowerCase();
	}
	return out;
}

const appearance = () =>
	/Dark/.test(
		spawnSync("defaults", ["read", "-g", "AppleInterfaceStyle"], {
			encoding: "utf8",
		}).stdout ?? "",
	)
		? "dark"
		: "light";

interface Rig {
	dir: string;
	themes: string;
	user: string;
	config: string;
	applied: string;
	items: string;
	yen: string;
}

/**
 * The theme name a `theme =` value names in the current appearance. A value
 * with a comma, an equal sign or a colon is a `light:,dark:` pair
 * (Config.zig `Theme.parseCLI`): entries split at commas, each at its first
 * colon; any other key is a config error and leaves the theme unset.
 */
function themeName(value: string): string | null {
	if (!/[,=:]/.test(value)) return value;
	const pair: Record<string, string> = {};
	for (const entry of value.split(",")) {
		const at = entry.indexOf(":");
		pair[at < 0 ? "" : entry.slice(0, at).trim()] = entry.slice(at + 1).trim();
	}
	const ok =
		Object.keys(pair).length === 2 && "light" in pair && "dark" in pair;
	if (!ok) return null;
	return (appearance() === "dark" ? pair.dark : pair.light) as string;
}

/** The engine as the stand-in models it: defaults, then the theme (user folder first), then the config's palette lines. */
function enginedColors(rig: Rig): Record<string, string> {
	const conf = readFileSync(
		existsSync(rig.applied) ? rig.applied : rig.config,
		"utf8",
	);
	const out = { ...DEFAULTS };
	let theme: string | null = null;
	for (const line of conf.split("\n")) {
		const m = /^theme = (.*)$/.exec(line);
		if (m) theme = m[1] as string;
	}
	if (theme !== null) theme = themeName(theme);
	if (theme !== null) {
		const file = [rig.user, rig.themes]
			.map((d) => join(d, theme as string))
			.find((p) => existsSync(p));
		if (file) Object.assign(out, parseTheme(readFileSync(file, "utf8")));
	}
	for (const line of conf.split("\n")) {
		const p = /^palette = (\d+)=#([0-9a-f]{6})$/.exec(line);
		if (p) out[`p${p[1]}`] = p[2] as string;
	}
	return out;
}

const ESC = String.fromCharCode(27);
const BEL = String.fromCharCode(7);
const rgb = (h: string) =>
	`rgb:${[0, 2, 4].map((i) => h.slice(i, i + 2).repeat(2)).join("/")}`;

/** Run the sweep on a pty whose far side answers OSC 10, 11 and 4 and DA1 from the stand-in engine. */
function runSweep(rig: Rig, mode: string): Promise<number | null> {
	const child = spawn(
		"python3",
		[
			"-c",
			"import pty,sys; pty.spawn(sys.argv[1:])",
			"perl",
			"-e",
			SWEEP_PL,
			mode,
			rig.items,
			rig.config,
			rig.themes,
			rig.user,
			rig.yen,
		],
		{
			stdio: ["pipe", "pipe", "pipe"],
			env: {
				...process.env,
				TH_TEST_CONFIG: rig.config,
				TH_TEST_APPLIED: rig.applied,
			},
		},
	);
	let buf = "";
	const query = new RegExp(
		`${ESC}\\](1[01]);\\?${BEL}|${ESC}\\]4;(\\d+);\\?${BEL}|${ESC}\\[c`,
	);
	child.stdout.on("data", (d: Buffer) => {
		buf += d.toString("latin1");
		for (;;) {
			const m = query.exec(buf);
			if (!m) break;
			buf = buf.slice(m.index + m[0].length);
			const c = enginedColors(rig);
			let reply = "\x1b[?62;22c";
			if (m[1])
				reply = `\x1b]${m[1]};${rgb(m[1] === "11" ? (c.bg as string) : (c.fg as string))}\x07`;
			else if (m[2])
				reply = `\x1b]4;${m[2]};${rgb(c[`p${m[2]}`] as string)}\x07`;
			child.stdin.write(reply);
		}
	});
	return new Promise((resolve) => {
		const timer = setTimeout(() => child.kill(), 60_000);
		child.on("exit", (code) => {
			clearTimeout(timer);
			resolve(code);
		});
	});
}

const NFD_NAME = "Nymphe\u0301as";
const RIG_THEMES = [
	RENAMED.shipped,
	PAIR.light,
	PAIR.dark,
	MISSING_FOR,
	OVERRIDE,
	NFD_NAME,
	"With Spaces And 'Quote'",
	// Three upstream names hold a colon, so the engine reads `theme = <name>`
	// as a pair and fails it; the name loads only as `light:<name>,dark:<name>`.
	"Paper Crane: Midnight Ink",
];

/** A clone in a temp folder: the shipped themes, one that sets only its background, the user folder, the config and a stand-in `yen`. */
function rig(control: boolean): Rig {
	const dir = tmp();
	const r: Rig = {
		dir,
		themes: join(dir, "themes"),
		user: join(dir, "user"),
		config: join(dir, "config.yen"),
		applied: join(dir, "applied.yen"),
		items: join(dir, "items.txt"),
		yen: join(dir, "yen"),
	};
	mkdirSync(r.themes);
	for (const name of RIG_THEMES)
		writeFileSync(join(r.themes, name), themeText(name));
	writeFileSync(join(r.themes, "Partial"), themeText("Partial", ["bg"]));
	// The stand-in `yen reload` returns at once and the engine applies the
	// config 0.2 s later, as the real signal does, so only the sentinel tells
	// the sweep when the new colors are there.
	writeFileSync(
		r.yen,
		`#!/bin/sh\n[ "$1" = reload ] || exit 2\n( sleep 0.2; cp "$TH_TEST_CONFIG" "$TH_TEST_APPLIED.tmp" && mv "$TH_TEST_APPLIED.tmp" "$TH_TEST_APPLIED" ) > /dev/null 2>&1 &\necho "Configuration reloaded"\n`,
	);
	chmodSync(r.yen, 0o755);
	// The launch config after the app's repair: the shipped name, or the
	// engine's name kept because a user theme has it.
	const launched = control ? RENAMED.engine : RENAMED.shipped;
	writeFileSync(r.config, [...BASE_LINES, `theme = ${launched}`].join("\n"));
	if (control) {
		mkdirSync(r.user);
		copyFileSync(
			join(r.themes, RENAMED_USER_SOURCE),
			join(r.user, RENAMED.engine),
		);
		spawnSync("perl", [
			"-e",
			CHANGE_PL,
			join(r.themes, OVERRIDE),
			join(r.user, OVERRIDE),
		]);
	}
	return r;
}

function kvOf(path: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of readFileSync(path, "utf8").split("\n")) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

const shipped = (r: Rig) =>
	readdirSync(r.themes).map((name) => ({
		name,
		sha256: createHash("sha256")
			.update(readFileSync(join(r.themes, name)))
			.digest("hex"),
	}));

/** The engine's theme list as `th-app` records it when the list is the manifest's. */
const listOf = (want: ReturnType<typeof expectedOf>) => ({
	list_count: String(want.count),
	list_resources: String(want.count),
	list_digest: want.listDigest,
});

/** The record a run of the steps would give for this rig. */
function recordOf(r: Rig, control: boolean): ThemeRecord {
	const want = expectedOf(COMMIT, shipped(r));
	return {
		id: control ? "th-control" : "th-candidate",
		control,
		copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
		themes: { count: String(want.count), digest: want.digest },
		items: splitCollect(kvOf(r.items)).items,
		steps: {
			"th-tools": { user_config_before: "absent" },
			"th-app": listOf(want),
			"th-user": control
				? { user_themes: "2", user_changed_bytes: "1" }
				: { user_themes: "0" },
			"th-validate": control
				? { "v.exit": "1", "v.notfound": "yes", "v.quiet": "no" }
				: { "v.exit": "0", "v.notfound": "no", "v.quiet": "yes" },
			"th-sweep": { sweep: existsSync(`${r.items}.done`) ? "done" : "stopped" },
			"th-end": { ended: "yes" },
		},
	};
}

describe("the sweep on a stand-in terminal", () => {
	test("the contract sweep holds every fact and the record stands", async () => {
		const r = rig(false);
		expect(await runSweep(r, "contract")).toBe(0);
		const rec = recordOf(r, false);
		const want = expectedOf(COMMIT, shipped(r));
		expect(
			spawnSync("perl", ["-e", DIGEST_PL, r.themes], {
				encoding: "utf8",
			}).stdout.trim(),
		).toBe(`${want.count} ${want.digest}`);
		const facts = judgeThemes(rec);
		expect(facts.filter((f) => !f.holds)).toEqual([]);
		expect(
			facts
				.map((f) => f.key)
				.filter((k) => k.startsWith("t."))
				.sort(),
		).toEqual([...want.keys].sort());
		expect(themeFindings(rec, want)).toEqual([]);
		// The composed spelling of the decomposed file name is the key the rows use.
		expect(rec.items[nameKey(NFD_NAME.normalize("NFC"))]).toBeDefined();
		// A theme that sets only its background takes the reference's other colors.
		const partial = parseItem(rec.items[nameKey("Partial")]);
		const ref = parseItem(rec.items["s.ref"]);
		expect(partial?.reply.slice(1)).toEqual(ref?.reply.slice(1) as string[]);
	}, 60_000);

	test("the control sweep fails every fact for its own reason and the record stands", async () => {
		const r = rig(true);
		expect(await runSweep(r, "control")).toBe(0);
		const rec = recordOf(r, true);
		const want = expectedOf(COMMIT, shipped(r));
		const facts = judgeThemes(rec);
		expect(facts.map((f) => [f.key, f.holds, f.reason])).toEqual(
			SPECIAL_FACTS.map((k) => [k, false, true]),
		);
		expect(themeFindings(rec, want)).toEqual([]);
	}, 60_000);

	test("a control fact that holds is a finding", async () => {
		const r = rig(true);
		expect(await runSweep(r, "control")).toBe(0);
		const rec = recordOf(r, true);
		const missing = parseItem(rec.items["s.missing"]) as NonNullable<
			ReturnType<typeof parseItem>
		>;
		rec.items["s.missing"] = [
			missing.n,
			"0",
			"yes",
			"ok",
			missing.expect.join(","),
			"=",
			missing.alt?.join(",") ?? "-",
			"yes",
		].join("|");
		rec.steps["th-validate"] = { "v.exit": "0", "v.quiet": "yes" };
		expect(themeFindings(rec, expectedOf(COMMIT, shipped(r)))).toEqual([
			"th-control: the control does not fail missing",
		]);
	}, 60_000);

	test("a control fact that fails for another reason is a finding", async () => {
		const r = rig(true);
		expect(await runSweep(r, "control")).toBe(0);
		const rec = recordOf(r, true);
		rec.steps["th-validate"] = { "v.exit": "1", "v.notfound": "no" };
		const out = themeFindings(rec, expectedOf(COMMIT, shipped(r)));
		expect(out).toHaveLength(1);
		expect(out[0]).toStartWith(
			"th-control: the control fails missing for another reason",
		);
	}, 60_000);
});

describe("the judge of a record", () => {
	const line = (
		reply: string,
		expect = "=",
		alt = "-",
		sentinel = "ok",
		guest = "yes",
	) => ["2", "0", "yes", sentinel, reply, expect, alt, guest].join("|");
	const colors = (c: string) => COLOR_KEYS.map(() => c).join(",");
	const base = (): ThemeRecord => ({
		id: "th-candidate",
		control: false,
		copy: { commit: COMMIT, version: "2.000", exe_sha256: "0".repeat(64) },
		themes: {
			count: "1",
			digest: expectedOf(COMMIT, [{ name: "A", sha256: SHA }]).digest,
		},
		items: {
			"s.renamed.config": "shipped",
			"s.renamed": line(colors("111111")).replace("|ok|", "|launch|"),
			"s.ref": line(colors("222222")),
			"s.pair": line(colors("333333"), "=", colors("444444")),
			"s.missing": line(colors("555555")),
			"s.override": line(colors("666666")),
			[nameKey("A")]: line(colors("777777")),
		},
		steps: {
			"th-tools": { user_config_before: "absent" },
			"th-app": listOf(expectedOf(COMMIT, [{ name: "A", sha256: SHA }])),
			"th-user": { user_themes: "0" },
			"th-validate": { "v.exit": "0", "v.quiet": "yes" },
			"th-sweep": { sweep: "done" },
			"th-end": { ended: "yes" },
		},
	});
	const want = expectedOf(COMMIT, [{ name: "A", sha256: SHA }]);

	test("a record where every fact holds stands", () => {
		expect(judgeThemes(base()).every((f) => f.holds)).toBe(true);
		expect(themeFindings(base(), want)).toEqual([]);
	});

	test("an engine theme list that is not the manifest's names is a finding", () => {
		const wrong = [
			{ list_count: "2", list_resources: "2", list_digest: want.listDigest },
			{ list_count: "1", list_resources: "0", list_digest: want.listDigest },
			{ list_count: "1", list_resources: "1", list_digest: "0".repeat(64) },
			{},
		];
		for (const list of wrong) {
			const r = base();
			r.steps["th-app"] = list;
			expect(themeFindings(r, want)).toEqual([
				"th-candidate: the engine's theme list (+list-themes --plain) is not the candidate's theme names",
			]);
		}
	});

	test("the list step records the engine's resource themes, counted and digested by byte order", () => {
		const dir = mkdtempSync(join(tmpdir(), "yen-326-list-"));
		const exe = join(dir, "yenverify");
		writeFileSync(
			exe,
			`#!/bin/sh\n[ "$1" = "+list-themes" ] && [ "$2" = "--plain" ] || exit 2\nprintf '%s\\n' 'b (resources)' '${NFD_NAME} (resources)' 'A (resources)'\necho 'noise' >&2\n`,
		);
		chmodSync(exe, 0o755);
		const out = spawnSync(
			"/bin/sh",
			["-c", `stop() { echo "stopped=$1"; exit 1; }\n${listScript(exe, dir)}`],
			{ encoding: "utf8" },
		);
		expect(out.status).toBe(0);
		const want3 = expectedOf(
			COMMIT,
			["b", NFD_NAME, "A"].map((name) => ({ name, sha256: SHA })),
		);
		expect(out.stdout.trim().split("\n")).toEqual([
			"list_count=3",
			"list_resources=3",
			`list_digest=${want3.listDigest}`,
		]);
	});

	test("a reply that differs from the file fails that theme's fact, and is not a finding", () => {
		const r = base();
		r.items[nameKey("A")] = line(
			colors("777777"),
			colors("777778"),
			"-",
			"ok",
			"no",
		);
		expect(judgeThemes(r).find((f) => f.key === nameKey("A"))?.holds).toBe(
			false,
		);
		expect(themeFindings(r, want)).toEqual([]);
	});

	test("a silent terminal fails the fact: a missing reply is never a match", () => {
		const r = base();
		const none = COLOR_KEYS.map(() => "none").join(",");
		r.items[nameKey("A")] = line(none, none, "-", "ok", "no");
		expect(judgeThemes(r).find((f) => f.key === nameKey("A"))?.holds).toBe(
			false,
		);
	});

	test("a sentinel that never came back fails the fact", () => {
		const r = base();
		r.items[nameKey("A")] = line(colors("777777"), "=", "-", "timeout", "no");
		expect(judgeThemes(r).find((f) => f.key === nameKey("A"))?.holds).toBe(
			false,
		);
	});

	test("a guest verdict that differs from the judge's is a finding", () => {
		const r = base();
		r.items[nameKey("A")] = line(colors("777777"), "=", "-", "ok", "no");
		expect(themeFindings(r, want)).toEqual([
			`th-candidate: ${nameKey("A")}: the guest's verdict differs from the judge's`,
		]);
	});

	test("an unfinished sweep, a missing theme and another copy are findings", () => {
		const r = base();
		r.steps["th-sweep"] = { sweep: "timeout" };
		delete r.items[nameKey("A")];
		r.copy.commit = "fff0000";
		expect(themeFindings(r, want)).toEqual([
			`th-candidate: the copy carries commit fff0000, not ${COMMIT}`,
			"th-candidate: the sweep did not end: timeout",
			"th-candidate: 1 shipped themes have no item",
		]);
	});

	test("a theme folder that is not the candidate's is a finding", () => {
		const r = base();
		r.themes.digest = "0".repeat(64);
		expect(themeFindings(r, want)).toEqual([
			"th-candidate: the copy's theme folder is not the candidate's",
		]);
	});

	test("the run table names one contract and one control", () => {
		expect(TH_RUNS).toEqual({
			"th-candidate": { control: false },
			"th-control": { control: true },
		});
		expect(MISSING).not.toBe(MISSING_FOR);
	});
});
