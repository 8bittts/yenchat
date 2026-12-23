import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import {
	CONFIG_FIXTURES,
	CONFIG_KIND,
	fixtureBytes,
	fixturesScript,
	LAUNCH_ALIVE_SECONDS,
	LAUNCHES,
	launchOf,
	launchScript,
	PREFS_LAUNCH,
	planSha256,
	RELEASE_FIXTURE,
	RELEASE_MANAGED_KEYS,
	readOf,
	readScript,
} from "../scripts/rebuild/lib/guest-config";
import {
	CONFIG_RECORD,
	type ConfigRecord,
	checkFindings,
	judgeRecord,
	rowFiles,
} from "../scripts/rebuild/lib/guest-config-check";
import { keyValues } from "../scripts/rebuild/lib/guest-remote";
import { APP_PATH, RUN_DIR } from "../scripts/rebuild/lib/guest-run";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";
import { SIGNED_RECEIPT } from "../scripts/rebuild/lib/signed-candidate";

const ROOT = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-guest-config-"));
afterAll(() => {
	spawnSync("/bin/rm", ["-R", temp]);
}, 60_000);

const main = (id: string): string => {
	const f = CONFIG_FIXTURES.find((x) => x.id === id);
	const file = f?.files.find((x) => x.name === f.main);
	if (!file) throw new Error(`no main file of ${id}`);
	return fixtureBytes(file).toString("latin1");
};

describe("the fixtures", () => {
	test("the 1.313 file sets every key the Settings of 1.313 writes, and has good lines after its invalid line", () => {
		const lines = main(RELEASE_FIXTURE).split("\n");
		expect(
			RELEASE_MANAGED_KEYS.filter(
				(key) => !lines.some((l) => l.startsWith(`${key} = `)),
			),
		).toEqual([]);
		// So a reader that stops at the invalid line fails.
		const bad = lines.indexOf("no-such-setting = 1");
		expect(bad).toBeGreaterThan(0);
		expect(lines.indexOf("keybind = ctrl+a>c=new_window")).toBeGreaterThan(bad);
		expect(
			lines.findIndex((l) => l.startsWith("config-file = ")),
		).toBeGreaterThan(bad);
	});

	test("have unique ids, and every rejected file but the unreadable one names its error", () => {
		const ids = CONFIG_FIXTURES.map((f) => f.id);
		expect(new Set(ids).size).toBe(ids.length);
		expect(
			CONFIG_FIXTURES.filter((f) => f.validate === "rejects" && !f.names).map(
				(f) => f.id,
			),
		).toEqual(["unreadable"]);
	});
});

// ---- the guest scripts against stubs ----

/** A folder that stands for the guest: its home, its run folder, an app and the system tools the scripts call. */
function guest(name: string) {
	const dir = join(temp, name);
	const app = join(dir, "YEN.app");
	const exe = join(app, "Contents/MacOS/yen");
	const bin = join(dir, "bin");
	const home = join(dir, "home");
	for (const d of [dirname(exe), bin, home, join(dir, "run")])
		mkdirSync(d, { recursive: true });
	const stub = (path: string, body: string) => {
		writeFileSync(path, `#!/bin/sh\n${body}\n`);
		chmodSync(path, 0o755);
	};
	const local = (script: string) =>
		script
			.replaceAll(RUN_DIR, join(dir, "run"))
			.replaceAll(APP_PATH, app)
			.replaceAll(`-lt ${LAUNCH_ALIVE_SECONDS} ]`, "-lt 1 ]")
			.replaceAll("sleep 3\n", "")
			.replaceAll("sleep 1\n", "sleep 0.1\n");
	const run = (script: string) => {
		const r = spawnSync("/bin/sh", ["-s"], {
			input: local(script),
			encoding: "utf8",
			env: {
				NODE_ENV: "test",
				HOME: home,
				PATH: `${bin}:/usr/bin:/bin:/usr/sbin:/sbin`,
			},
		});
		return { ...r, stdout: r.stdout.replaceAll(app, APP_PATH) };
	};
	const pid = join(dir, "pid");
	const live = `[ -f "${pid}" ] && kill -0 "$(cat "${pid}")" 2> /dev/null`;
	stub(
		join(bin, "pgrep"),
		`case "$2" in
yen) ${live} && cat "${pid}" ;;
login) ${live} && [ ! -e "${dir}/no-pane" ] && echo 1 ;;
*) exit 1 ;;
esac`,
	);
	stub(join(bin, "ps"), `${live} && echo "${exe}"`);
	stub(join(bin, "defaults"), `echo "$@" >> "${dir}/defaults.txt"`);
	const opens = (body: string) =>
		stub(
			join(bin, "open"),
			`C="$HOME/Library/Application Support/com.yenchat.yen"\n${body}\n/bin/sleep 60 > /dev/null 2>&1 &\necho $! > "${pid}"`,
		);
	const place = () => {
		for (const f of CONFIG_FIXTURES)
			for (const file of f.files) {
				const to = join(dir, "run/config/fx", f.id, file.name);
				mkdirSync(dirname(to), { recursive: true });
				writeFileSync(to, fixtureBytes(file));
			}
	};
	return { dir, exe, run, stub, opens, place };
}

describe("the guest scripts", () => {
	test("the fixture step refuses another archive and another file", () => {
		const g = guest("fixtures");
		g.place();
		const from = join(g.dir, "run/config/fx");
		const to = join(g.dir, "run/fx.tgz");
		const pack = () => {
			spawnSync("/usr/bin/tar", ["-czf", to, "-C", from, "."]);
			return new Bun.CryptoHasher("sha256")
				.update(readFileSync(to))
				.digest("hex");
		};
		const good = g.run(fixturesScript(pack()));
		expect([good.status, keyValues(good.stdout).get("marker")]).toEqual([
			0,
			"cf-fixtures",
		]);
		expect(g.run(fixturesScript("0".repeat(64))).status).not.toBe(0);
		writeFileSync(join(from, "valid/config.yen"), "other\n");
		expect(g.run(fixturesScript(pack())).status).not.toBe(0);
	}, 30_000);

	test("the read step tells a good reader from one that loses a line, hides an error or dies", () => {
		// A reader that prints the file's own good lines, names an unknown key and
		// dies of an empty file.
		const read = (name: string, themed = "") => {
			const g = guest(`read-${name}`);
			g.place();
			g.stub(
				g.exe,
				`f="$HOME/.config/yen/config.yen"
case "$1" in
+show-config) case "$HOME" in */home-empty) kill -SEGV $$ ;; esac; [ "$YEN_CLI_SUPPORT_ACTIONS" = 1 ] || exit 9; cat "$f" 2> /dev/null; exit 0 ;;
+validate-config) if grep -q '^no-such-key' "$f" 2> /dev/null; then echo "$f:1:no-such-key: unknown field"; exit 1; fi; if [ -n "${themed}" ] && grep -q '^theme = Nord' "$f" 2> /dev/null; then echo "${themed}"; exit 1; fi; exit 0 ;;
esac`,
			);
			const r = g.run(readScript());
			expect(r.status).toBe(0);
			return (id: string) => readOf(keyValues(r.stdout), id);
		};
		const simple = read("simple");
		expect(simple("unknown-key")).toEqual({
			validate_exit: 1,
			named: true,
			show_exit: 0,
			missing: [],
		});
		expect(simple("valid")).toEqual({
			validate_exit: 0,
			named: true,
			show_exit: 0,
			missing: [],
		});
		// It reads no include and does not name the invalid line.
		expect(simple(RELEASE_FIXTURE)).toEqual({
			validate_exit: 0,
			named: false,
			show_exit: 0,
			missing: [4],
		});
		// With a theme that loads, the engine reads the file's values again and
		// names an unknown field without the file and the line.
		const themed = read("themed", "no-such-setting: unknown field");
		expect(themed(RELEASE_FIXTURE)).toMatchObject({
			validate_exit: 1,
			named: true,
		});
		expect(simple("empty").show_exit).toBe(139);
	}, 180_000);

	const launch = (name: string, id: string, body: string) => {
		const g = guest(name);
		g.place();
		g.opens(body.replaceAll("$DIR", g.dir));
		const r = g.run(launchScript(id));
		expect([r.status, r.stderr]).toEqual([0, ""]);
		const defaults = readFileSync(join(g.dir, "defaults.txt"), "utf8");
		return { facts: launchOf(keyValues(r.stdout), id), defaults };
	};

	test("the launch step sees a file left alone, a theme line added, and any other line changed", () => {
		const config = (id: string, body: string) =>
			launch(`${id}-${body.length}`, id, body).facts.config;
		expect(config("valid", "true")).toEqual({
			same_bytes: true,
			same_mtime: true,
			lines_kept: true,
		});
		expect(config("valid", 'touch -t 203001010000 "$C/config.yen"')).toEqual({
			same_bytes: true,
			same_mtime: false,
			lines_kept: true,
		});
		// The theme repair ends a cut line before it adds its own.
		for (const [id, line] of [
			["cut-line", "\\ntheme = YEN\\n"],
			["nul-byte", "theme = YEN\\n"],
		] as const)
			expect([id, config(id, `printf '${line}' >> "$C/config.yen"`)]).toEqual([
				id,
				{ same_bytes: false, same_mtime: false, lines_kept: true },
			]);
		expect(
			config("missing-theme", 'echo "theme = YEN" > "$C/config.yen"'),
		).toMatchObject({ lines_kept: false });
		expect(
			config("unreadable", 'chmod 644 "$C/config.yen"; : > "$C/config.yen"'),
		).toMatchObject({ lines_kept: false });
	}, 180_000);

	test("the launch step reports a pane, a missing pane and a crash record", () => {
		const good = launch("prefs", PREFS_LAUNCH, "true");
		expect(good.facts).toEqual({
			from_installed: true,
			alive_seconds: 1,
			alive_at_end: true,
			ended_by: "term",
			panes: 1,
			crash_new: 0,
			installer_new: 0,
			config: null,
		});
		expect(good.defaults).toContain(
			"write com.yenchat.yen YENNotificationVolumeBuild -string loud",
		);
		expect(
			launch(
				"crash",
				PREFS_LAUNCH,
				'touch "$DIR/no-pane"; mkdir -p "$HOME/.local/state/yen/crash"; : > "$HOME/.local/state/yen/crash/a.yencrash"',
			).facts,
		).toMatchObject({ panes: 0, crash_new: 1 });
	}, 60_000);
});

// ---- the judge ----

const pins = readPins(ROOT);

/** A complete record in which the candidate keeps every rule. */
function sound(): ConfigRecord {
	const pin = pins.candidate;
	return {
		id: "config",
		kind: CONFIG_KIND,
		evidence: "executed",
		finished: true,
		generator: "scripts/rebuild/98-guest-config.ts --run",
		plan_sha256: planSha256(),
		candidate: {
			commit: pin.commit,
			executable_sha256: pin.executable_sha256,
			manifest_sha256: pin.manifest_sha256,
			tar_sha256: pin.tar_sha256,
		},
		boot: {},
		cleanup: { deleted: true },
		host_before: {},
		idle_wait_seconds: 0,
		steps: [
			{ name: "sv-replace-candidate", markers: { codesign: "verified" } },
			{
				name: "cf-read",
				markers: { installed_exe_sha256: pin.executable_sha256 },
			},
		],
		reads: Object.fromEntries(
			CONFIG_FIXTURES.map((f) => [
				f.id,
				{
					validate_exit: f.validate === "rejects" ? 1 : 0,
					named: true,
					show_exit: 0,
					missing: [],
				},
			]),
		),
		launches: Object.fromEntries(
			LAUNCHES.map((id) => [
				id,
				{
					from_installed: true,
					alive_seconds: 20,
					alive_at_end: true,
					ended_by: "term",
					panes: id === "invalid-utf8" ? 0 : 1,
					crash_new: 0,
					installer_new: 0,
					config:
						id === PREFS_LAUNCH
							? null
							: { same_bytes: true, same_mtime: true, lines_kept: true },
				},
			]),
		),
	};
}

const ROWS = [
	"rebuild/rows/inventory-acceptance.jsonl",
	"rebuild/rows/entry-workspace.jsonl",
];
const COPIED = [
	"rebuild/sets.json",
	...ROWS,
	"rebuild/reference.json",
	"rebuild/captures/reference-artifact-files.jsonl",
	...readdirSync(join(ROOT, dirname(SIGNED_RECEIPT))).map((name) =>
		join(dirname(SIGNED_RECEIPT), name),
	),
];

/** This repository's pins and rows in a folder of their own; each case writes its record there. */
const judging = join(temp, "tree");
for (const path of COPIED) {
	mkdirSync(dirname(join(judging, path)), { recursive: true });
	copyFileSync(join(ROOT, path), join(judging, path));
}
mkdirSync(dirname(join(judging, CONFIG_RECORD)), { recursive: true });

/** The findings on a sound record after `spoil` changes it. */
function findings(
	spoil?: (r: ConfigRecord) => unknown,
	forbid: string[] = [],
): string[] {
	const record = sound();
	spoil?.(record);
	writeFileSync(join(judging, CONFIG_RECORD), canonicalJson(record));
	return judgeRecord(judging, forbid).findings;
}

/** The two rows this record judges, as the writer would leave them. */
const outcomes = () =>
	rowFiles(judging, []).map(([, text]) => {
		const row = text
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as Record<string, unknown>)
			.find((r) =>
				["IAC-config-file-compat", "EWS-config-launch-no-write"].includes(
					String(r.id),
				),
			);
		return [row?.id, row?.status, row?.candidate_evidence];
	});

describe("the judge", () => {
	test("a sound record passes both rows, and a row that says otherwise is stale", () => {
		expect(findings()).toEqual([]);
		expect(outcomes()).toEqual([
			["IAC-config-file-compat", "pass", CONFIG_RECORD],
			["EWS-config-launch-no-write", "pass", CONFIG_RECORD],
		]);
		const written = rowFiles(judging, []);
		for (const [path, text] of written)
			writeFileSync(join(judging, path), text);
		expect(checkFindings(judging, [])).toEqual([]);
		for (const [path, text] of written)
			writeFileSync(
				join(judging, path),
				text
					.split("\n")
					.map((l) =>
						l.includes(`"candidate_evidence":"${CONFIG_RECORD}"`)
							? l.replace('"status":"pass"', '"status":"pending"')
							: l,
					)
					.join("\n"),
			);
		expect(checkFindings(judging, [])).toEqual(
			ROWS.map(
				(path) => `${path}: stale; run bun scripts/rebuild/98-guest-config.ts`,
			),
		);
	});

	const read = (r: ConfigRecord, id: string) =>
		r.reads[id] as ConfigRecord["reads"][string];
	const launched = (r: ConfigRecord, id: string) =>
		r.launches[id] as ConfigRecord["launches"][string];

	test("each fault is the one finding and keeps both rows pending", () => {
		for (const [finding, spoil] of [
			[
				"not the pinned candidate",
				(r) => {
					r.candidate.tar_sha256 = "0".repeat(64);
				},
			],
			[
				"the pinned candidate was not in place",
				(r) => {
					(r.steps[1] as { markers: object }).markers = {};
				},
			],
			[
				"a record of another plan",
				(r) => {
					r.plan_sha256 = "0".repeat(64);
				},
			],
			[
				"the run did not finish or left its clone",
				(r) => {
					r.cleanup = {};
				},
			],
			[
				"valid: no result",
				(r) => {
					r.reads = Object.fromEntries(
						Object.entries(r.reads).filter(([id]) => id !== "valid"),
					);
				},
			],
			[
				"launch valid: no result",
				(r) => {
					r.launches = Object.fromEntries(
						Object.entries(r.launches).filter(([id]) => id !== "valid"),
					);
				},
			],
			[
				"valid: +validate-config exited 1, not 0",
				(r) => {
					read(r, "valid").validate_exit = 1;
				},
			],
			[
				"wrong-type: +validate-config exited 0, not 1",
				(r) => {
					read(r, "wrong-type").validate_exit = 0;
				},
			],
			[
				"nul-byte: +validate-config exited 139, not 0 or 1",
				(r) => {
					read(r, "nul-byte").validate_exit = 139;
				},
			],
			[
				"unknown-key: +validate-config does not name :no-such-key: unknown field",
				(r) => {
					read(r, "unknown-key").named = false;
				},
			],
			[
				"empty: +show-config exited 142",
				(r) => {
					read(r, "empty").show_exit = 142;
				},
			],
			[
				`${RELEASE_FIXTURE}: +show-config does not print click-repeat-interval = 300`,
				(r) => {
					read(r, RELEASE_FIXTURE).missing = [4];
				},
			],
			[
				"launch valid: the app did not run from the installed bundle",
				(r) => {
					launched(r, "valid").from_installed = false;
				},
			],
			[
				"launch nan-size: lived 2 s of 20",
				(r) => {
					Object.assign(launched(r, "nan-size"), {
						alive_seconds: 2,
						alive_at_end: false,
					});
				},
			],
			[
				"launch empty: ended by kill, not term",
				(r) => {
					launched(r, "empty").ended_by = "kill";
				},
			],
			[
				"launch unreadable: opened no pane",
				(r) => {
					launched(r, "unreadable").panes = 0;
				},
			],
			[
				"launch invalid-utf8: opened a pane, so its known cause is out of date",
				(r) => {
					launched(r, "invalid-utf8").panes = 1;
				},
			],
			[
				"launch invalid-utf8: 1 crash records",
				(r) => {
					launched(r, "invalid-utf8").crash_new = 1;
				},
			],
			[
				"launch invalid-utf8: lived 3 s of 20",
				(r) => {
					Object.assign(launched(r, "invalid-utf8"), {
						alive_seconds: 3,
						alive_at_end: false,
					});
				},
			],
			[
				"launch invalid-utf8: changed the file that its known cause keeps",
				(r) => {
					Object.assign(launched(r, "invalid-utf8").config ?? {}, {
						same_bytes: false,
					});
				},
			],
			[
				`launch ${PREFS_LAUNCH}: 1 crash records`,
				(r) => {
					launched(r, PREFS_LAUNCH).crash_new = 1;
				},
			],
			[
				"launch valid: asked to install developer tools",
				(r) => {
					launched(r, "valid").installer_new = 1;
				},
			],
			[
				"launch bad-action: changed a line other than the theme",
				(r) => {
					Object.assign(launched(r, "bad-action").config ?? {}, {
						lines_kept: false,
					});
				},
			],
			[
				"launch valid: wrote a config file whose theme loads",
				(r) => {
					Object.assign(launched(r, "valid").config ?? {}, {
						same_mtime: false,
					});
				},
			],
		] as [string, (r: ConfigRecord) => unknown][]) {
			expect(findings(spoil)).toEqual([`${CONFIG_RECORD}: ${finding}`]);
			expect(outcomes().map(([, status]) => status)).toEqual([
				"pending",
				"pending",
			]);
		}
	});

	test("only invalid UTF-8 in a font name may open no pane", () => {
		for (const id of LAUNCHES.filter((x) => x !== "invalid-utf8"))
			expect(
				findings((r) => {
					launched(r, id).panes = 0;
				}),
			).toEqual([`${CONFIG_RECORD}: launch ${id}: opened no pane`]);
	});

	test("a launch may add the theme line to a file with no theme that loads", () => {
		expect(
			findings((r) =>
				Object.assign(launched(r, "bad-action").config ?? {}, {
					same_bytes: false,
					same_mtime: false,
				}),
			),
		).toEqual([]);
	});

	test("a guest name in the record is a finding", () => {
		const named = (r: ConfigRecord) => {
			r.host_before = { note: "studio-mac" };
		};
		expect(findings(named, ["studio-mac"])).toHaveLength(1);
	});

	test("the committed record holds and its rows are the writer's", () => {
		expect(checkFindings(ROOT, [])).toEqual([]);
	});
});
