import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { SNAPSHOT_PL } from "../scripts/rebuild/lib/guest-collect";
import type { Steps } from "../scripts/rebuild/lib/guest-rows";
import {
	CLEAR,
	CONFIG,
	EXTRA_PATHS,
	judgeRepair,
	LISTS,
	type List,
	type Listing,
	listFile,
	listScript,
	PLANTED,
	parseListing,
	plantScript,
	quietScript,
	REPAIR_CONTROL,
	REPAIR_SOURCES,
	repairFacts,
	repairSteps,
	UNNAMED,
	withExtraPaths,
} from "../scripts/rebuild/lib/guest-rows-repair";

// clear-app-cache.sh deletes paths of a home. One that is too wide
// takes a person's own files, and its text cannot show that. A guest run fills
// a home, runs the repair scripts and compares the lists. Here only the
// filling, the lists and the judge run, on a temporary home with stand-ins for
// the scripts: the real ones end every YEN on the Mac that runs them.

setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const cacheScript = readFileSync(join(root, CLEAR), "utf8");
const IDS = [
	"com.yenchat.yen",
	"com.yenchat.yenverify",
	"com.mitchellh.ghostty",
];
const YEN_HOME = "Library/Application Support/com.yenchat.yen";
/** What YEN makes itself in its data folder, by the script's header. */
const MADE = [
	"MovingWallpaper",
	"sound-packs",
	"sound-packs-install.lock",
	"sounds",
	"update-seen-version",
];
const COPIES = "Library/Application Support/yen-config-backups";
const FIXED = "theme = YEN\nfont-size = 14\n# cli: a comment that stays\n";

let work = "";
beforeAll(() => {
	work = realpathSync(mkdtempSync(join(tmpdir(), "yen-repair-")));
});
afterAll(() => rmSync(work, { recursive: true, force: true }));

const drop = (home: string, path: string) =>
	rmSync(join(home, path), { recursive: true, force: true });
const put = (home: string, path: string, text: string) => {
	mkdirSync(dirname(join(home, path)), { recursive: true });
	writeFileSync(join(home, path), text);
};

/** diagnose-yen-cli.sh --fix, as its row describes it. */
function fix(home: string): void {
	cpSync(join(home, CONFIG), join(home, `${CONFIG}.backup.20261222-080000`));
	writeFileSync(join(home, CONFIG), FIXED);
}

/** clear-app-cache.sh, as its header describes it. */
function clear(home: string): void {
	const copy = join(home, COPIES, "20261222-080100");
	const data = join(home, YEN_HOME);
	const mine = readdirSync(data).filter((name) => !MADE.includes(name));
	const carry = (from: string, to: string) => {
		for (const name of mine)
			cpSync(join(from, name), join(to, name), { recursive: true });
	};
	carry(data, copy);
	for (const path of PLANTED.cleared) drop(home, path);
	drop(home, YEN_HOME);
	carry(copy, data);
}

interface Scripts {
	before?: (home: string) => void;
	rest?: (home: string) => void;
	diagnose?: (home: string) => void;
	fix?: (home: string) => void;
	clear?: (home: string) => void;
}

let homes = 0;
/** Fill a home, act in place of each script, and give the lists. */
function play(scripts: Scripts = {}): Record<List, Listing> {
	homes += 1;
	const dir = join(work, String(homes));
	const home = join(dir, "home");
	mkdirSync(home, { recursive: true });
	writeFileSync(join(dir, "snap.pl"), SNAPSHOT_PL);
	const sh = (script: string) => {
		const r = spawnSync("/bin/sh", ["-s"], {
			input: script,
			env: { ...process.env, HOME: home },
			encoding: "utf8",
		});
		expect(r.status, r.stderr).toBe(0);
		return r.stdout;
	};
	expect(sh(plantScript())).toContain("marker=rr-plant");
	for (const id of IDS) put(home, `Library/Preferences/${id}.plist`, id);
	const list = (name: List) => {
		expect(sh(listScript(name, dir, ""))).toContain(`marker=rr-list-${name}`);
		return parseListing(readFileSync(join(dir, listFile(name)), "utf8"));
	};
	scripts.before?.(home);
	const acts: { [L in List]?: ((home: string) => void) | undefined } = {
		rested: scripts.rest,
		diagnosed: scripts.diagnose,
		fixed: scripts.fix ?? fix,
		cleared: scripts.clear ?? clear,
	};
	return Object.fromEntries(
		LISTS.map((name) => {
			acts[name]?.(home);
			return [name, list(name)];
		}),
	) as Record<List, Listing>;
}

const DONE = { exit: "0", prompts: "0", app_running: "no" };
const CLEARED = {
	...DONE,
	steps: "12",
	container_files: "0",
	container_markers: "2",
	container_others: ".com.apple.containermanagerd.metadata.plist",
};
const STEPS: Steps = {
	"rr-rest": { quiet_after: "3" },
	"rr-diagnose": { ...DONE, names_cli: "1" },
	"rr-fix": { ...DONE, names_cli: "1" },
	"rr-clear": CLEARED,
	"rr-rest-again": { quiet_after: "7" },
};
const failing = (scripts: Scripts = {}, steps = STEPS) =>
	judgeRepair(steps, repairFacts(play(scripts)))
		.filter((f) => !f.holds)
		.map((f) => f.fact);

describe("the judge of the repair scripts", () => {
	test("accepts scripts that do only their job", () => {
		expect(failing()).toEqual([]);
	});

	test("refuses the control's 2 extra deletes, one of them named by no marker", () => {
		expect(PLANTED.markers).not.toContain(UNNAMED);
		const wide = (home: string) => {
			for (const path of EXTRA_PATHS) drop(home, path);
			clear(home);
		};
		expect(failing({ clear: wide })).toEqual(REPAIR_CONTROL);
		const unnamed = (home: string) => {
			drop(home, UNNAMED);
			clear(home);
		};
		expect(failing({ clear: unnamed })).toEqual(["only-intended-paths-change"]);
	});

	test.each(["rr-rest", "rr-rest-again"])(
		"refuses a guest that never came to rest at %s",
		(name) => {
			for (const step of [{ quiet_after: "never" }, {}])
				expect(failing({}, { ...STEPS, [name]: step })).toEqual([
					"guest-was-quiet-before-each-count",
				]);
		},
	);

	test.each<[string, Scripts, string[]]>([
		[
			"a diagnosis that writes",
			{ diagnose: (home) => put(home, "Projects/new.txt", "x") },
			["diagnose-changes-nothing"],
		],
		[
			"a fix that takes the comment too",
			{
				fix: (home) => {
					fix(home);
					writeFileSync(join(home, CONFIG), "theme = YEN\nfont-size = 14\n");
				},
			},
			["fix-removes-only-the-invalid-lines", "config-restored"],
		],
		[
			"a fix without a copy",
			{ fix: (home) => writeFileSync(join(home, CONFIG), FIXED) },
			["fix-removes-only-the-invalid-lines"],
		],
		[
			"a config that did not come back",
			{
				clear: (home) => {
					clear(home);
					drop(home, CONFIG);
				},
			},
			["config-restored", "only-intended-paths-change"],
		],
		[
			"a background image that did not come back",
			{
				clear: (home) => {
					clear(home);
					drop(home, `${YEN_HOME}/backgrounds`);
				},
			},
			["markers-kept", "only-intended-paths-change"],
		],
		[
			"a file beside the config that did not come back",
			{
				clear: (home) => {
					clear(home);
					drop(home, `${YEN_HOME}/colors.conf`);
				},
			},
			["markers-kept", "only-intended-paths-change"],
		],
		[
			"a path that stays",
			{
				clear: (home) => {
					clear(home);
					put(home, "Library/Caches/com.yenchat.yen/Cache.db", "x");
				},
			},
			["cache-script-clears-each-path", "only-intended-paths-change"],
		],
	])("refuses %s", (_, scripts, facts) => {
		expect(failing(scripts)).toEqual(facts);
	});

	test("lets macOS change a folder only when it did so with no script, and never one with a planted path", () => {
		const cache = "Library/Caches/com.apple.example/state.db";
		const touched = (home: string) => {
			clear(home);
			put(home, cache, String(Math.random()));
		};
		expect(failing({ clear: touched })).toEqual(["only-intended-paths-change"]);
		const rest = (home: string) => put(home, cache, "at rest");
		expect(failing({ rest, clear: touched })).toEqual([]);

		const preference = (name: string) => (home: string) => {
			if (name.endsWith("Other")) clear(home);
			put(home, `Library/Preferences/com.apple.${name}.plist`, name);
		};
		expect(failing({ clear: preference("Other") })).toEqual([
			"only-intended-paths-change",
		]);
		expect(
			failing({ rest: preference("First"), clear: preference("Other") }),
		).toEqual([]);

		const gone = (home: string) => {
			clear(home);
			drop(home, cache);
		};
		expect(failing({ rest, clear: gone })).toEqual([
			"only-intended-paths-change",
		]);

		const marker = "Library/Caches/com.yenchat.yenverify/Cache.db";
		const loud = (home: string) => put(home, marker, "at rest");
		const taken = (home: string) => {
			clear(home);
			drop(home, marker);
		};
		expect(failing({ rest: loud, clear: taken })).toEqual(REPAIR_CONTROL);
	});

	test("lets a macOS service write to its own open database, and nothing more", () => {
		const base = "Library/HTTPStorages/com.apple.example/httpstorages.sqlite";
		const facts = (path: string, act: (home: string) => void) =>
			failing({
				before: (home) => put(home, path, "before"),
				clear: (home) => {
					clear(home);
					act(home);
				},
			});
		const write = (path: string) => (home: string) =>
			put(home, path, "a later text");
		for (const path of [base, `${base}-wal`, `${base}-shm`])
			expect(facts(path, write(path)), path).toEqual([]);
		const refused = ["only-intended-paths-change"];
		expect(facts(`${base}-wal`, (h) => drop(h, `${base}-wal`))).toEqual(
			refused,
		);
		for (const path of [
			"Library/HTTPStorages/com.apple.example/state.plist",
			"Library/HTTPStorages/com.example.app/httpstorages.sqlite-wal",
			"Projects/com.apple.example/notes.sqlite",
		])
			expect(facts(path, write(path)), path).toEqual(refused);
	});

	test.each<[string, Steps]>([
		["asked for a permission", { "rr-clear": { ...CLEARED, prompts: "1" } }],
		["stopped early", { "rr-clear": { ...CLEARED, steps: "7" } }],
		["failed", { "rr-clear": { ...CLEARED, exit: "1" } }],
		["opened YEN", { "rr-clear": { ...CLEARED, app_running: "yes" } }],
		[
			"left a file in a container",
			{ "rr-clear": { ...CLEARED, container_files: "1" } },
		],
		[
			"left a file in a container that no list names",
			{ "rr-clear": { ...CLEARED, container_others: "notes.txt" } },
		],
	])("refuses a cache script that %s", (_, change) => {
		expect(failing({}, { ...STEPS, ...change })).toEqual([
			"cache-script-clears-each-path",
		]);
	});

	test("refuses a cache script that takes the file of another container", () => {
		const steps = {
			...STEPS,
			"rr-clear": { ...CLEARED, container_markers: "1" },
		};
		expect(failing({}, steps)).toEqual(["markers-kept"]);
	});

	test("reads no cut list", () => {
		const whole = "R\tHOME\tpresent\nF\t0644\t1\tab\tHOME\ta\nEND\n";
		expect(parseListing(whole).size).toBe(1);
		expect(() => parseListing(whole.replace("END\n", ""))).toThrow("cut");
		expect(() => parseListing(whole.replace("present", "absent"))).toThrow(
			"no home",
		);
	});
});

describe("the filled home follows the cache script", () => {
	/** Each home path that a delete of the script names. */
	const deleted = cacheScript
		.split("\n")
		.map((line) => /^\s*(?:rm -\w+|rmdir) ~\/(.+?) 2>/.exec(line)?.[1])
		.filter((path) => path !== undefined)
		.map((path) =>
			path.replaceAll("\\ ", " ").replaceAll("${bundle}", "com.yenchat.yen"),
		);

	test("with a planted file at every path that the script names", () => {
		expect(deleted.length).toBeGreaterThanOrEqual(9);
		const bare = deleted.filter((path) => {
			const start = path.replace(/[[*].*$/, "");
			return ![...PLANTED.cleared, ...PLANTED.emptied].some((p) =>
				p.startsWith(start),
			);
		});
		expect(bare).toEqual([]);
	});

	test("and the control adds its 2 deletes to the script's own", () => {
		const wide = withExtraPaths(cacheScript);
		const added = wide
			.split("\n")
			.filter((line) => !cacheScript.split("\n").includes(line));
		expect(added).toEqual(EXTRA_PATHS.map((p) => `rm -r "$HOME/${p}"`));
		expect(() => withExtraPaths("exit 0\n")).toThrow("no step 5");
	});

	test("and the run goes on only when the names in the home stand still", () => {
		const dir = join(work, "quiet");
		const home = join(dir, "home");
		mkdirSync(home, { recursive: true });
		writeFileSync(join(dir, "snap.pl"), SNAPSHOT_PL);
		const wait = (nap: string) => {
			const r = spawnSync("/bin/sh", ["-s"], {
				input: quietScript(dir, "", nap),
				env: { ...process.env, HOME: home },
				encoding: "utf8",
			});
			expect(r.status, r.stderr).toBe(0);
			return r.stdout.trim();
		};
		expect(wait(":")).toBe("quiet_after=3");
		const early = `if [ "$turn" -le 4 ]; then echo x > "$HOME/new-$turn"; fi`;
		expect(wait(early)).toBe("quiet_after=7");
		expect(wait(`echo x > "$HOME/late-$turn"`)).toBe("quiet_after=never");
	});

	test("and each script that a step runs is in the repository and is sent to the guest", () => {
		const run = repairSteps("a".repeat(64)).flatMap(({ script }) =>
			[...script.matchAll(/yen-terminal\/customizations\/\S+?\.sh/g)].map(
				([path]) => path,
			),
		);
		expect(run.length).toBeGreaterThanOrEqual(3);
		for (const path of run) {
			expect(REPAIR_SOURCES).toContain(path);
			expect(existsSync(join(root, path)), path).toBe(true);
		}
	});

	test("and each guest step is valid shell", () => {
		for (const { name, script } of repairSteps("a".repeat(64))) {
			const r = spawnSync("/bin/sh", ["-n"], { input: script });
			expect(r.status, name).toBe(0);
			expect(script).toContain(`marker=${name}`);
		}
	});
});
