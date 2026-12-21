import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AU_DIR,
	AUTO_RUNS,
	RECORDS,
	STEPS,
	stepsDigest,
} from "../scripts/rebuild/lib/guest-auto";
import { AUTO_DIR, stopReason } from "../scripts/rebuild/lib/guest-auto-check";
import {
	GRAPH,
	HOLDER_RUNS,
	HOLDER_STEPS,
	holderStop,
	readScript,
	TRACES,
} from "../scripts/rebuild/lib/guest-holders";
import {
	chainsOf,
	type Graph,
	graphsOf,
	holdings,
	nodeOf,
	windowsSeen,
} from "../scripts/rebuild/lib/guest-holders-read";
import { RUN_DIR } from "../scripts/rebuild/lib/guest-run";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";
import {
	AUTORELEASE_TREE,
	LEAK_TREE,
	SIDEBAR_TREE,
	UNDO_TREE,
} from "./fixtures/holder-trees";

// Which object keeps a closed pane (`_docs/16-rebuild.md`): the limits the run
// keeps in the clone, with stand-ins for the system's tools, and the reader
// with what the real tool printed for planted owners.

const ROOT = join(import.meta.dir, "..");
const scratch: string[] = [];
const temp = () => {
	const dir = mkdtempSync(join(tmpdir(), "yen-254-"));
	scratch.push(dir);
	return dir;
};
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});
const joined = (tree: string) => chainsOf(tree).map((c) => c.join(" <- "));

const SHELL_STEPS_AFTER_IDE_REMOVAL =
	"3581333c5425edad2e647a69ba9e1470f0a7b9b510c808ae6c5c357e93441800";
const SHELL_STEPS_BEFORE_IDE_REMOVAL =
	"ac2ce2dfeb10c3dfc6eb2cb326197b5ba5683dd81f98f7514052218b0eba2c3a";

describe("the steps", () => {
	const names = HOLDER_STEPS.map((s) => s.name);
	test("are those of the shell family up to its cycles, and the judged lists stay as they are", () => {
		const at = STEPS.shell.findIndex((s) => s.name === "au-cycles");
		expect(HOLDER_STEPS.slice(0, at)).toEqual(STEPS.shell.slice(0, at));
		expect(names.slice(at)).toEqual([
			"au-holders-allowed",
			"au-holders",
			"au-end-2",
			"au-holders-read",
			"se-apple-events",
			"au-closing",
		]);
		// Every judged script record was made with the list as it is now. The
		// shell records predate decision ide-removal, which took the yen ide
		// commands out of the pane report, so they hold the earlier list's
		// digest and the shell list's digest is pinned here as the source holds it.
		const judged = Object.keys(RECORDS);
		expect(judged.length).toBe(8);
		expect(stepsDigest("shell")).toBe(SHELL_STEPS_AFTER_IDE_REMOVAL);
		for (const name of judged) {
			const record = JSON.parse(
				readFileSync(join(REPO_ROOT, AUTO_DIR, `${name}.json`), "utf8"),
			);
			const want = name.startsWith("au-shell-")
				? SHELL_STEPS_BEFORE_IDE_REMOVAL
				: stepsDigest("script");
			expect([name, record.steps_sha256]).toEqual([name, want]);
		}
		for (const name of Object.keys(HOLDER_RUNS))
			expect(AUTO_RUNS[name]).toBeUndefined();
	});

	test("read only what the run started, save no contents and change no setting", () => {
		const own = HOLDER_STEPS.filter((s) => s.name.startsWith("au-holders"));
		const text = own.map((s) => s.script).join("\n");
		for (const s of own) {
			const r = spawnSync("/bin/sh", ["-n"], {
				input: s.script,
				encoding: "utf8",
			});
			expect([s.name, r.stderr]).toEqual([s.name, ""]);
		}
		const tools = text
			.split("\n")
			.filter((l) => /\/usr\/bin\/(leaks|heap) /.test(l));
		expect(tools.length).toBeGreaterThan(0);
		for (const l of tools) expect(l).toContain("--noContent");
		expect(text.match(/^.*graph (?:sleep|app|"\$1") .*$/gm)?.join("\n")).toBe(
			[
				'graph sleep "$own"; kill "$own"',
				`  if [ "$(ps -o comm= -p "$app")" = "/Applications/YEN.app/Contents/MacOS/yen" ]; then graph app "$app"; else echo "graph_app=no-app|0|0|none"; fi`,
				'  look "from_$1"; graph "$1" "$app"; look "to_$1"',
			].join("\n"),
		);
		expect(text.match(/DevToolsSecurity -\S+/g)).toEqual([
			"DevToolsSecurity -status",
		]);
		expect(text).not.toMatch(
			/\b(sudo|csrutil|spctl|tccutil|killall|pkill|xcode-select|osascript)\b/,
		);
	});
});

describe("one graph", () => {
	/** Run `graph` with a stand-in for `leaks`, and one for `ps` that names an asking program once `asks` exists. */
	const graph = (leaks: string, seconds = 180) => {
		const dir = temp();
		const tool = (name: string, text: string) =>
			writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
		tool("leaks", leaks.replaceAll("DIR", dir));
		tool(
			"ps",
			`echo "  10 /sbin/launchd"; if [ -e "${dir}/asks" ]; then echo "  77 /System/x/SecurityAgent"; fi`,
		);
		const r = spawnSync("/bin/sh", ["-s"], {
			input:
				`set -e\n${GRAPH}\ngraph one 4242\necho "ended=$(kill -0 "$tool" 2> /dev/null && echo no || echo yes)"\n`
					.replaceAll("/usr/bin/leaks", join(dir, "leaks"))
					.replaceAll(AU_DIR, dir)
					.replace("-ge 180", `-ge ${seconds}`),
			encoding: "utf8",
			env: { ...process.env, PATH: `${dir}:/usr/bin:/bin` },
		});
		expect([r.status, r.stderr]).toEqual([0, ""]);
		return r.stdout.replace(/\|(\d+)\|\d+\|/, "|$1|n|");
	};
	const save =
		'for a in "$@"; do case "$a" in --outputGraph=*) echo x > "${a#*=}" ;; esac; done';

	test("is saved, also when the tool found leaks", () => {
		expect(graph(save)).toBe("graph_one=saved|0|n|none\nended=yes\n");
		expect(graph(`${save}; exit 1`)).toBe(
			"graph_one=saved|1|n|none\nended=yes\n",
		);
	});
	test("is refused in the tool's own words, or failed", () => {
		const words =
			"leaks cannot examine process 1 (x) because you do not have appropriate privileges to examine it; try running with sudo.";
		expect(graph(`echo "${words}" >&2; exit 255`)).toBe(
			"graph_one=refused|255|n|none\nended=yes\n",
		);
		expect(graph("exit 3")).toBe("graph_one=failed|3|n|none\nended=yes\n");
	});
	test("stops at a dialog, also one that stays after a saved graph, and ends the tool", () => {
		expect(graph('touch "DIR/asks"; exec sleep 60')).toMatch(
			/^graph_one=dialog\|\d+\|n\|SecurityAgent\nended=yes\n$/,
		);
		expect(graph(`${save}; touch "DIR/asks"`)).toBe(
			"graph_one=dialog|0|n|SecurityAgent\nended=yes\n",
		);
	}, 20_000);
	test("stops at its time limit", () => {
		expect(graph("exec sleep 60", 2)).toMatch(
			/^graph_one=timeout\|\d+\|n\|none\nended=yes\n$/,
		);
	}, 20_000);
});

describe("a run stops", () => {
	const kv = (o: Record<string, string>) => new Map(Object.entries(o));
	const allowed = (o: Record<string, string>) =>
		holderStop(
			"au-holders-allowed",
			kv({
				graph_sleep: "saved|0|2|none",
				graph_app: "saved|0|4|none",
				app_surfaces: "6",
				...o,
			}),
		);
	test("at a refusal or a dialog, and says which", () => {
		expect(allowed({})).toBeNull();
		expect(allowed({ graph_sleep: "refused|255|1|none" })).toBe(
			"refused at sleep",
		);
		expect(allowed({ graph_app: "dialog|143|2|SecurityAgent" })).toBe(
			"dialog at app by SecurityAgent",
		);
		expect(allowed({ app_surfaces: "0" })).toBe(
			"the app's graph names no surface",
		);
		expect(holderStop("au-holders", kv({ halted: "timeout at after-1" }))).toBe(
			"timeout at after-1",
		);
		expect(holderStop("au-holders", kv({}))).toBe("no word");
		expect(holderStop("au-holders", kv({ halted: "no" }))).toBeNull();
		expect(holderStop("au-panes", kv({}))).toBeNull();
		// The shared rule throws at its own words, which would lose what the run saw.
		const own = HOLDER_STEPS.filter((s) => s.name.startsWith("au-holders"));
		for (const s of own) {
			const keys = [...s.script.matchAll(/echo "([a-z_]+)=/g)].map((m) => m[1]);
			expect(keys.length).toBeGreaterThan(0);
			for (const k of keys)
				expect([k, stopReason(s.name, kv({ [k ?? ""]: "x" }))]).toEqual([
					k,
					null,
				]);
		}
	});
});

describe("the owners", () => {
	test("of each planted case are read from what the tool printed, without addresses", () => {
		expect(joined(UNDO_TREE)[0]).toEndWith(
			"_NSUndoBlockInvocation._handler <- _NSUndoEndMark.next <- _NSUndoStack._head <- ExpiringUndoManager._undoStack <- Region owner __DATA __common: 'static Holder.undo'",
		);
		expect(joined(SIDEBAR_TREE)).toEqual([
			"Swift._ContiguousArrayStorage<Swift.AnyObject>.countAndCapacity + 16 <- FakeController.tree <- Swift._ContiguousArrayStorage<Swift.AnyObject>.countAndCapacity + 16 <- FakeSidebarModel.tabs <- Region owner __DATA __common: 'static Holder.sidebar'",
		]);
		expect(joined(AUTORELEASE_TREE)[1]).toBe(
			"@autoreleasepool content <- Region __DATA_DIRTY /usr/lib/dyld __DATA_DIRTY __common: '_main_thread'",
		);
		expect(chainsOf(LEAK_TREE)).toEqual([]);
		for (const tree of [UNDO_TREE, SIDEBAR_TREE, AUTORELEASE_TREE])
			expect(joined(tree).join("\n")).not.toMatch(/0x[0-9a-f]+/);
		expect(nodeOf("0x1006dc7f0 [64]    +16:  0x1006dc800")).toBe(
			"unnamed block",
		);
	});

	test("take their depth from where each count starts, whatever its width", () => {
		const tree = [
			"    83 <YEN.SurfaceView 0x1000> [1536]",
			"      24 <Window 0x2000> [896]    +32: _firstResponder 0x1000",
			"      + 8 <Container 0x3000> [768]    +64: _viewRoot 0x2000",
			"      + ! 8 <Storage 0x4000> [64]     +0: __strong  0x3000",
			"      + 16 Region owner __DATA __common: 'static Holder.a'",
			"      59 <Controller 0x5000> [64]   +8: surface 0x1000",
			"      + 59 Region owner __DATA __common: 'static Holder.b'",
		].join("\n");
		expect(joined(tree)).toEqual([
			"Window._firstResponder <- Container._viewRoot <- Storage",
			"Window._firstResponder <- Region owner __DATA __common: 'static Holder.a'",
			"Controller.surface <- Region owner __DATA __common: 'static Holder.b'",
		]);
	});

	// Surfaces a and b stay open. c is closed and kept, then d is.
	const WINDOW = ["TerminalWindow.surfaceTree", "Region x: 'windows'"];
	const KEEPER = ["Keeper.last", "Region x: 'keeper'"];
	const STACK = ["Region Stack thread 0 main"];
	const graph = (
		name: string,
		surfaces: Record<string, string[][]>,
		models = Object.keys(surfaces).length,
	): Graph => ({
		name,
		objects: [
			...Object.keys(surfaces).map((address) => ({
				address,
				kind: "YEN.SurfaceView",
			})),
			...Array.from({ length: models }, (_, i) => ({
				address: `m${i}`,
				kind: "YEN.Surface",
			})),
		],
		traces: Object.entries(surfaces).map(([address, chains]) => ({
			address,
			chains,
			partial: false,
		})),
	});
	const open = { a: [WINDOW, STACK], b: [WINDOW] };
	const two = "1.0|2,3|none";
	const three = "1.0|2,3,7|7";
	const looks = (o: Record<string, string>) =>
		Object.fromEntries(
			Object.entries(o).flatMap(([g, v]) => [
				[`from_${g}`, v],
				[`to_${g}`, v],
			]),
		);

	test("of a kept pane are the chains that both graphs of one count show, without the stack", () => {
		const graphs = [
			graph("before-1", open),
			graph("middle-1", { ...open, c: [KEEPER, STACK, ["Passing.x"]] }),
			graph("middle-2", { ...open, c: [KEEPER] }),
			graph("next-1", { ...open, d: [KEEPER, STACK] }),
		];
		const h = holdings(
			graphs,
			looks({
				"before-1": two,
				"middle-1": three,
				"middle-2": three,
				"next-1": three,
			}),
		);
		expect(h.map((x) => [x.graph, x.result, x.panes, x.surfaces])).toEqual([
			["before-1", "let go", 2, 2],
			["middle-1", "kept", 2, 3],
			["middle-2", "kept", 2, 3],
			["next-1", "kept", 2, 3],
		]);
		expect(h[1]?.owners).toEqual([
			{ chains: [KEEPER], more: 0, stack_only: 1, graphs: 2, partial: false },
		]);
		expect(h[3]?.owners).toEqual([
			{ chains: [KEEPER], more: 0, stack_only: 1, graphs: 1, partial: false },
		]);
		expect(windowsSeen(graphs)).toBe(true);
	});

	test("are not named where the graph cannot tell", () => {
		const one = (g: Graph, from: string, to = from) =>
			holdings([graph("before-1", open), g], {
				...looks({ "before-1": two }),
				[`from_${g.name}`]: from,
				[`to_${g.name}`]: to,
			})[1];
		const kept = graph("after-1", { ...open, c: [KEEPER] });
		expect(one(kept, three, two)?.result).toBe(
			"the count changed during the graph",
		);
		expect(one(graph("after-1", open), three)?.result).toBe(
			"below the surface",
		);
		expect(one(kept, two)?.result).toBe("a surface with no terminal");
		expect(one(graph("after-1", { a: [WINDOW] }), two)?.result).toBe(
			"fewer surfaces than panes",
		);
		// With the kept pane in every graph nothing tells it from the open ones.
		const all = [kept, graph("next-1", { ...open, c: [KEEPER] })];
		const h = holdings(all, looks({ "after-1": three, "next-1": three }));
		expect(h[0]?.result).toBe("kept, not told from the open panes");
		expect(h[0]?.owners).toEqual([]);
	});

	test("count only when the panes that stayed open show their window", () => {
		expect(windowsSeen([])).toBe(false);
		expect(windowsSeen([graph("before-1", { a: [WINDOW], b: [STACK] })])).toBe(
			false,
		);
	});
});

describe("the file of traces", () => {
	test("is written by the guest's step and read back, and a cut trace says so", () => {
		const dir = temp();
		const hold = join(dir, "holders");
		mkdirSync(hold);
		for (const f of ["sleep", "app", "middle-1"])
			writeFileSync(join(hold, `${f}.memgraph`), "x");
		const tool = (name: string, text: string) =>
			writeFileSync(join(dir, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
		tool(
			"heap",
			`cat <<'X'
Process 1: 2 zones
0x1a: YEN.SurfaceView (16 bytes)
0x2b: YEN.Surface (32 bytes)
0x3c: TitlebarTabsTahoeTerminalWindow (640 bytes)
0x4d: YEN.SurfaceView (16 bytes)
X`,
		);
		tool(
			"leaks",
			`case "$*" in *0x4d*) echo cut; exit 2 ;; esac\ncat <<'X'\n${SIDEBAR_TREE}X`,
		);
		const r = spawnSync("/bin/sh", ["-s"], {
			input: readScript()
				.replaceAll("/usr/bin/leaks", join(dir, "leaks"))
				.replaceAll("/usr/bin/heap", join(dir, "heap"))
				.replaceAll(AU_DIR, dir)
				.replaceAll(RUN_DIR, dir),
			encoding: "utf8",
		});
		expect([r.status, r.stderr]).toEqual([0, ""]);
		const graphs = graphsOf(readFileSync(join(dir, TRACES), "utf8"));
		expect(graphs.map((g) => g.name)).toEqual(["middle-1"]);
		expect(graphs[0]?.objects.map((o) => o.kind)).toEqual([
			"YEN.SurfaceView",
			"YEN.Surface",
			"TitlebarTabsTahoeTerminalWindow",
			"YEN.SurfaceView",
		]);
		expect(
			graphs[0]?.traces.map((t) => [t.address, t.chains.length, t.partial]),
		).toEqual([
			["0x1a", 1, false],
			["0x4d", 0, true],
		]);
	});
});

describe("the runner", () => {
	test("takes only the signed copy for the candidate, before it connects, and knows no other run", () => {
		const work = temp();
		const tar = join(work, "other.tar");
		writeFileSync(tar, "not the copy");
		const go = (name: string) =>
			spawnSync(
				"bun",
				[
					join(ROOT, "scripts/rebuild/13-guest-automation.ts"),
					...["--run", name, "--ssh", "nobody@invalid.invalid"],
					...["--work", work, "--forbid", "a-user,a-host", "--tar", tar],
				],
				{ encoding: "utf8" },
			);
		const r = go("au-holders-candidate");
		expect([r.status, r.stderr.includes("not the signed copy")]).toEqual([
			1,
			true,
		]);
		expect(go("au-other").stderr).toContain("--run must be one of");
	}, 60_000);
});
