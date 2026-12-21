import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { machinePrivacyContext } from "../scripts/lib/rebuild-data";
import { privateTokenFindings } from "../scripts/rebuild/17-guest-evaluation";
import {
	AUTO_RUNS,
	STEPS,
	stepsDigest,
} from "../scripts/rebuild/lib/guest-auto";
import { holdersDigest } from "../scripts/rebuild/lib/guest-holders";
import {
	QUIT_WAIT,
	QUIT_WAIT_RUNS,
	QUIT_WAIT_STEPS,
	quitWaitDigest,
	quitWaitShows,
	WINDOWS_JS,
} from "../scripts/rebuild/lib/guest-quit-wait";
import {
	nohookDigest,
	rearmDigest,
	restartsDigest,
} from "../scripts/rebuild/lib/guest-restarts";
import { SV_DIR } from "../scripts/rebuild/lib/guest-survival";

// The quit-wait runs (`_docs/16-rebuild.md` → Shells, AppleScript and cycles
// in the guest) watch what the app does while the quit after the cycles
// waits. They answer a question beside the judged runs: they leave the judged
// lists and their recorded digests as they are, reuse the judged steps up to
// the cycles unchanged, and keep a failed sample or window list as a failure.

const ROOT = join(import.meta.dir, "..");
const scratch: string[] = [];
const temp = () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "y284-")));
	scratch.push(dir);
	return dir;
};
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const names = (steps: { name: string }[]) => steps.map((s) => s.name);
const recordOf = (name: string) =>
	JSON.parse(
		readFileSync(
			join(ROOT, "rebuild/guest/automation", `${name}.json`),
			"utf8",
		),
	) as { steps_sha256: string };

describe("the quit-wait list", () => {
	test("leaves the judged lists and their digests as they are", () => {
		// The shell records predate decision ide-removal, which took the yen ide
		// commands out of the pane report, and the script records are older than
		// the pane fragments, so both lists' digests are pinned here as the
		// source holds them.
		expect(recordOf("au-shell-release-1").steps_sha256).toBe(
			"ac2ce2dfeb10c3dfc6eb2cb326197b5ba5683dd81f98f7514052218b0eba2c3a",
		);
		expect(stepsDigest("shell")).toBe(
			"3581333c5425edad2e647a69ba9e1470f0a7b9b510c808ae6c5c357e93441800",
		);
		expect(stepsDigest("script")).toBe(
			"d40b1ae8d177650f1c7f692ca41152aa11e613a859ba65c0ccc9ae9c6b845daa",
		);
	});

	test("takes the judged shell steps up to the quit after the cycles unchanged, then watches that quit", () => {
		const end = STEPS.shell.findIndex((s) => s.name === "au-end-2");
		const judged = STEPS.shell.slice(0, end);
		const shared = QUIT_WAIT_STEPS.slice(0, end);
		expect(names(shared)).toEqual(names(judged));
		for (const [i, step] of shared.entries())
			expect(step).toEqual(judged[i] as (typeof judged)[number]);
		expect(names(QUIT_WAIT_STEPS.slice(end))).toEqual([
			"au-quit-wait",
			"au-quit-wait-read",
			"se-apple-events",
			"au-closing",
		]);
		const closing = STEPS.shell.slice(-2);
		expect(QUIT_WAIT_STEPS.slice(-2)).toEqual(closing);
	});

	test("is no judged run and has a digest of its own", () => {
		expect(Object.keys(QUIT_WAIT_RUNS).sort()).toEqual([
			"au-quit-wait-candidate",
			"au-quit-wait-release",
		]);
		for (const run of Object.keys(QUIT_WAIT_RUNS))
			expect(Object.keys(AUTO_RUNS)).not.toContain(run);
		const digests = [
			quitWaitDigest(),
			holdersDigest(),
			restartsDigest(),
			rearmDigest(),
			nohookDigest(),
			stepsDigest("shell"),
			stepsDigest("script"),
		];
		expect(new Set(digests).size).toBe(digests.length);
	});

	test("asks the app to quit through the judged quit script, and keeps its answer", () => {
		const watch = QUIT_WAIT_STEPS.find((s) => s.name === "au-quit-wait");
		expect(watch?.script).toContain(`"${SV_DIR}/quit.js"`);
		expect(QUIT_WAIT).not.toContain("> /dev/null 2>&1 || true");
		expect(QUIT_WAIT).toContain("quit_request=");
	});
});

/**
 * Run the wait with stand-ins: `osascript` answers the quit request (and ends
 * the app when `quit` is `ends`) and lists windows; `sample` writes a file or
 * fails; `look` prints a look in the judged form.
 */
function wait(opts: {
	quit: "ends" | "stays";
	sample?: string;
	windows?: string;
	limit?: number;
	/** Whether the sample makes a program that asks the user start. */
	asks?: boolean;
}) {
	const dir = temp();
	const tool = (name: string, text: string) =>
		writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
	const app = spawnSync("/bin/sh", [
		"-c",
		`/bin/sleep 40 > /dev/null 2>&1 & echo $!`,
	])
		.stdout.toString()
		.trim();
	tool(
		"osascript",
		`case "$3" in
  *quit.js) ${opts.quit === "ends" ? `( sleep 1; kill ${app} ) > /dev/null 2>&1 &` : ""} echo sent ;;
  *) echo windows >> "${dir}/order"; ${opts.windows ?? 'echo "all=3 n=1 41_0_1_0,0,800,600_1_unnamed"'} ;;
esac`,
	);
	tool(
		"sample",
		`echo sample >> "${dir}/order"\n${(
			opts.sample ??
				'for a in "$@"; do last="$a"; done; echo "Call graph: main thread" > "$last"'
		).replaceAll("DIR", dir)}`,
	);
	if (opts.asks)
		tool(
			"ps",
			`echo "  10 /sbin/launchd"; if [ -e "${dir}/asks" ]; then echo "  77 /System/x/SecurityAgent"; fi`,
		);
	const script = `set -e
look() { echo "$1=0.0|0,2,4|none"; }
kept() { echo "$1.kept=none"; }
${QUIT_WAIT}
quit_wait ${app} "${dir}/qw" ${opts.limit ?? 30} 1
echo "alive_after=$(kill -0 ${app} 2> /dev/null && echo yes || echo no)"
`
		.replaceAll("/usr/bin/osascript", join(dir, "osascript"))
		.replaceAll("/usr/bin/sample", join(dir, "sample"))
		.replaceAll(`${SV_DIR}/quit.js`, join(dir, "quit.js"));
	const started = Date.now();
	const r = spawnSync("/bin/sh", ["-s"], {
		input: script,
		encoding: "utf8",
		env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
	});
	spawnSync("/bin/kill", [app]);
	expect([r.status, r.stderr]).toEqual([0, ""]);
	const kv = new Map(
		r.stdout
			.trim()
			.split("\n")
			.map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
	);
	return { kv, seconds: (Date.now() - started) / 1000, dir };
}

describe("the wait after the quit request", () => {
	test("ends when the app ends, and says so", () => {
		const { kv, seconds } = wait({ quit: "ends" });
		expect(kv.get("ended_by")).toBe("quit");
		expect(kv.get("quit_request")).toBe("sent");
		expect(kv.get("alive_after")).toBe("no");
		expect(seconds).toBeLessThan(10);
		// The look, windows and sample taken before the request.
		expect(kv.get("look_pre")).toBe("0.0|0,2,4|none");
		expect(kv.get("windows_pre")).toBe(
			"all=3 n=1 41_0_1_0,0,800,600_1_unnamed",
		);
		expect(kv.get("sample_pre")).toMatch(/^ok\|0\|\d+\|[0-9a-f]{12}$/);
	}, 20_000);

	test("ends at its limit, then ends the app by SIGKILL, with a look, a window list and a sample each time", () => {
		const { kv, seconds } = wait({ quit: "stays", limit: 3 });
		expect(kv.get("ended_by")).toBe("quit-timeout");
		expect(kv.get("alive_after")).toBe("no");
		expect(seconds).toBeGreaterThanOrEqual(3);
		expect(seconds).toBeLessThan(8);
		// One snapshot per tick of 1 s inside a limit of 3 s.
		const snaps = Number(kv.get("snaps"));
		expect(snaps).toBeGreaterThanOrEqual(2);
		expect(snaps).toBeLessThanOrEqual(3);
		for (let i = 1; i <= snaps; i++) {
			expect(kv.get(`look_${i}`)).toBe("0.0|0,2,4|none");
			expect(kv.get(`windows_${i}`)).toStartWith("all=3 n=1 ");
			expect(kv.get(`sample_${i}`)).toStartWith("ok|0|");
		}
		expect(Number(kv.get("quit_seconds"))).toBeGreaterThanOrEqual(3);
		expect(Number(kv.get("quit_seconds"))).toBeLessThan(5);
	}, 30_000);

	test("lists the windows before it samples, at every snapshot", () => {
		const { kv, dir } = wait({ quit: "stays", limit: 3 });
		const snaps = Number(kv.get("snaps")) + 1;
		const order = readFileSync(join(dir, "order"), "utf8").trim().split("\n");
		expect(order).toEqual(
			Array.from({ length: snaps }, () => ["windows", "sample"]).flat(),
		);
	}, 30_000);

	test("keeps a sample or a window list that failed as failed, in the tool's words", () => {
		const { kv } = wait({
			quit: "stays",
			limit: 2,
			sample: 'echo "sample cannot examine process 1: no access" >&2; exit 1',
			windows: 'echo "execution error: no window server (-600)" >&2; exit 1',
		});
		expect(kv.get("ended_by")).toBe("quit-timeout");
		for (const at of ["pre", "1"]) {
			expect(kv.get(`sample_${at}`)).toBe(
				"failed|1|sample cannot examine process 1_ no access",
			);
			expect(kv.get(`windows_${at}`)).toBe(
				"failed|1|execution error_ no window server _-600_",
			);
		}
	}, 30_000);

	test("records a sample that wrote nothing as failed, and a listing that printed nothing as empty", () => {
		const { kv } = wait({
			quit: "ends",
			sample: "exit 0",
			windows: "exit 0",
		});
		expect(kv.get("sample_pre")).toBe("failed|0|no output");
		expect(kv.get("windows_pre")).toBe("failed|0|no output");
	}, 20_000);
});

describe("the window list", () => {
	// The record of a run is refused when it holds a private token
	// (`writePrivate` in 13-guest-automation.ts); a window list holds only
	// numbers, so its form must never read as an address.
	const scan = (windows: string) =>
		privateTokenFindings(JSON.stringify({ windows_1: windows }), {
			privacy: machinePrivacyContext(),
			forbid: [],
		}).map((f) => f.problem);

	test("lists a real process's windows in fields the privacy scan accepts", () => {
		const dir = temp();
		writeFileSync(join(dir, "windows.js"), WINDOWS_JS);
		const dock = spawnSync("/bin/ps", ["-axo", "pid=,comm="], {
			encoding: "utf8",
		})
			.stdout.split("\n")
			.map((l) => l.trim().split(/\s+/))
			.find((x) => x[1]?.endsWith("/Dock.app/Contents/MacOS/Dock"))?.[0];
		expect(dock).toBeDefined();
		const r = spawnSync(
			"/usr/bin/osascript",
			["-l", "JavaScript", join(dir, "windows.js"), String(dock)],
			{ encoding: "utf8" },
		);
		expect(r.status).toBe(0);
		const out = r.stdout.trim();
		const [, count, ...rest] = out.split(" ");
		expect(Number(count?.replace("n=", ""))).toBeGreaterThan(0);
		for (const w of rest.join(" ").split(";"))
			expect(w).toMatch(
				/^\d+_-?\d+_[01]_-?\d+,-?\d+,\d+,\d+_[0-9.]+_(named|unnamed)$/,
			);
		expect(scan(out)).toEqual([]);
	}, 30_000);

	test("the colon form of the same fields reads as an address", () => {
		// The control: the form the first runs recorded was refused.
		expect(
			scan(
				"all=43 n=2 96:0:1:232,247,596,621:1:unnamed;71:0:0:0,700,64,64:1:unnamed",
			),
		).toContain("IP address");
		expect(
			scan(
				"all=43 n=2 96_0_1_232,247,596,621_1_unnamed;71_0_0_0,700,64,64_1_unnamed",
			),
		).toEqual([]);
	});
});

describe("a program that asks the user", () => {
	test("stops the samples and is named, and the wait goes on", () => {
		const { kv } = wait({
			quit: "stays",
			limit: 2,
			asks: true,
			sample:
				'touch "DIR/asks"; for a in "$@"; do last="$a"; done; echo x > "$last"',
		});
		expect(kv.get("sample_pre")).toBe("dialog|0|SecurityAgent");
		expect(kv.get("sample_1")).toBe("skipped|0|asked by SecurityAgent");
		expect(kv.get("ended_by")).toBe("quit-timeout");
	}, 30_000);
});

describe("what one run shows", () => {
	const seen = (first: string, ended: string) => ({
		"au-cycles": { "before.sockets": "5", before_1: first },
		"au-quit-wait": {
			ended_by: ended,
			snaps: "6",
			sample_pre: "ok|0|10|abcdefabcdef",
			sample_1: "failed|1|no access",
			windows_pre: "all=3 n=1 41_0_1_0,0,800,600_1_unnamed",
			windows_1: "failed|1|no window server",
		},
	});
	test("names a held launch from its first look, and counts what each snapshot kept", () => {
		expect(quitWaitShows(seen("12.2|0,2,4,6,8,10|8", "quit-timeout"))).toEqual({
			held_first: "yes",
			ended_by: "quit-timeout",
			snaps: 6,
			samples_ok: 1,
			samples_failed: 1,
			windows_ok: 1,
			windows_failed: 1,
		});
		expect(quitWaitShows(seen("12.2|0,2,4,6,10|none", "quit")).held_first).toBe(
			"no",
		);
	});
});

describe("the runner", () => {
	test("takes only the signed copy for the candidate, before it connects", () => {
		const work = temp();
		const tar = join(work, "other.tar");
		writeFileSync(tar, "not the copy");
		const r = spawnSync(
			"bun",
			[
				join(ROOT, "scripts/rebuild/13-guest-automation.ts"),
				...[
					"--run",
					"au-quit-wait-candidate",
					"--ssh",
					"nobody@invalid.invalid",
				],
				...["--work", work, "--forbid", "a-user,a-host", "--tar", tar],
			],
			{ encoding: "utf8" },
		);
		expect([r.status, r.stderr.includes("not the signed copy")]).toEqual([
			1,
			true,
		]);
	}, 60_000);
});
