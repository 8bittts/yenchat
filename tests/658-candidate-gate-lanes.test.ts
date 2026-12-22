// The lanes of `08-candidate-gates.ts` (`_docs/16-rebuild.md` → Candidate root
// → Candidate gates). A run may trust its lanes only when a dead lane and a
// change that never ran both fail it, when each lane works on its own copy and
// leaves it as it was, and when the record does not show which lane was first.
// The first tests give stand-ins for the lanes; the last ones start real lanes
// on a small fixture bundle.

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { type ChildProcess, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { startLane } from "../scripts/rebuild/08-candidate-gates";
import { controlFindings } from "../scripts/rebuild/lib/candidate-gates";
import {
	CONTROLS,
	type Control,
} from "../scripts/rebuild/lib/candidate-gates-controls";
import {
	laneShares,
	MAX_LANES,
	namedControls,
	runInLanes,
	type Stage,
} from "../scripts/rebuild/lib/candidate-gates-lanes";
import { GATES } from "../scripts/rebuild/lib/candidate-gates-run";
import { bundleDigest } from "../scripts/rebuild/lib/candidate-root-build";
import { REPO_ROOT } from "../scripts/rebuild/lib/host";

// A real lane runs every gate of the bundle, each in a sandbox of its own.
setDefaultTimeout(60_000);

const temps: string[] = [];
afterAll(() => {
	for (const t of temps) rmSync(t, { recursive: true, force: true });
});

function put(path: string, data: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, data);
}

/** A run's work folder with an unchanged fixture bundle and fixture inputs. */
function fixture(): { work: string; stage: Stage } {
	const work = realpathSync(mkdtempSync(join(tmpdir(), "yen-658-")));
	temps.push(work);
	const pristine = {
		bundle: join(work, "pristine-app/YEN.app"),
		inputs: join(work, "pristine-inputs"),
	};
	put(join(pristine.bundle, "Contents/Resources/lib/common.sh"), "# YEN\n");
	put(join(pristine.inputs, "notice.txt"), "notice\n");
	const scratch = join(work, "gates");
	const ctx = {
		root: REPO_ROOT,
		scratch,
		app: join(scratch, "YEN.app"),
		built: join(scratch, "as-built/YEN.app"),
		inputs: join(scratch, "inputs"),
		allowlist: join(REPO_ROOT, "scripts/lib/fingerprint-allowlist.txt"),
	};
	const digest = {
		bundle: bundleDigest(pristine.bundle),
		inputs: bundleDigest(pristine.inputs),
	};
	return { work, stage: { ctx, pristine, digest } };
}

// ---------------------------------------------------------------- stand-ins

const SIX = CONTROLS.slice(0, 6);
const ids = (controls: { id: string }[]) => controls.map((c) => c.id);

/** A lane that runs `program` with its folder, its number and a function that writes the results of `ids`. */
const standIn =
	(program: string) =>
	(lane: string): ChildProcess =>
		spawn(
			process.execPath,
			[
				"-e",
				`const fs = require("node:fs");
const [folder, number] = [${JSON.stringify(lane)}, ${basename(lane)}];
const { controls } = JSON.parse(fs.readFileSync(folder + "/lane.json", "utf8"));
const done = (list) => fs.writeFileSync(folder + "/runs.json", JSON.stringify(
	list.map((id) => ({ id, ran: [], failed: {}, restored: true }))));
const until = async (path) => { while (!fs.existsSync(path)) await Bun.sleep(5); };
${program}`,
			],
			{ stdio: ["ignore", "inherit", "inherit"] },
		);

const run = (program: string, controls: Control[] = SIX, given = fixture()) =>
	runInLanes(controls, given.stage, given.work, standIn(program));

describe("the lanes of a gate run", () => {
	test("are at most 4, and share out every change once", () => {
		expect(MAX_LANES).toBe(4);
		const all = ids(CONTROLS);
		const shares = laneShares(all);
		expect(shares).toHaveLength(4);
		expect(shares.flat().sort()).toEqual([...all].sort());
		const sizes = shares.map((s) => s.length);
		expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
		expect(laneShares(["a", "b"])).toEqual([["a"], ["b"]]);
		expect(laneShares([])).toEqual([]);
	});

	test("give the results in the order of the list, whichever ends first", async () => {
		// Each lane ends only after the next one, so the first lane ends last.
		const lastFirst =
			'if (number < 4) await until(folder + "/../" + (number + 1) + "/runs.json"); done(controls.reverse());';
		expect(ids(await run(lastFirst))).toEqual(ids(SIX));
		const firstFirst =
			'if (number > 1) await until(folder + "/../" + (number - 1) + "/runs.json"); done(controls);';
		expect(ids(await run(firstFirst))).toEqual(ids(SIX));
	});

	test("fail the run when one dies, after the others have ended", async () => {
		const given = fixture();
		const [, second = "", , , , sixth = ""] = ids(SIX);
		// The dead lane left results, and the last 2 lanes end well after it.
		const dies =
			'if (number === 2) { done(controls); process.kill(process.pid, "SIGKILL"); await Bun.sleep(60000); } await Bun.sleep(number * 150); done(controls);';
		await expect(run(dies, SIX, given)).rejects.toThrow(
			`lane 2 (${second}, ${sixth}): it ended with SIGKILL`,
		);
		for (const other of [1, 3, 4])
			expect(existsSync(join(given.work, `lanes/${other}/runs.json`))).toBe(
				true,
			);
	});

	test("fail the run when one exits with an error or leaves no result", async () => {
		await expect(
			run("done(controls); if (number === 3) process.exit(7);"),
		).rejects.toThrow(`lane 3 (${SIX[2]?.id}): it ended with exit 7`);
		await expect(run("if (number !== 4) done(controls);")).rejects.toThrow(
			`lane 4 (${SIX[3]?.id}): it ended without a result`,
		);
	});

	test("fail the run when a lane cannot start", async () => {
		const { work, stage } = fixture();
		await expect(
			runInLanes(SIX, stage, work, () => spawn(join(work, "no-such-tool"))),
		).rejects.toThrow("ENOENT");
	});

	test("fail the run when a change never ran, or ran twice", async () => {
		await expect(
			run("done(number === 1 ? controls.slice(1) : controls);"),
		).rejects.toThrow(`${SIX[0]?.id}: 0 runs, expected one`);
		await expect(
			run(
				`done(number === 1 ? [...controls, ${JSON.stringify(SIX[1]?.id)}] : controls);`,
			),
		).rejects.toThrow(`${SIX[1]?.id}: 2 runs, expected one`);
	});
});

// -------------------------------------------------------------- real lanes

const SCRIPT = join(REPO_ROOT, "scripts/rebuild/08-candidate-gates.ts");

describe.skipIf(process.platform !== "darwin")("a real lane", () => {
	test("changes and restores its own copy, and runs every gate of the bundle", async () => {
		const { work, stage } = fixture();
		const controls = namedControls("name-in-path,composed-name");
		// `startLane` without its output, which names every fault of the fixture.
		const runs = await runInLanes(controls, stage, work, (lane) =>
			spawn(process.execPath, [SCRIPT, "--lane", lane], { stdio: "ignore" }),
		);
		expect(ids(runs)).toEqual(["name-in-path", "composed-name"]);
		const gates = ids(GATES.filter((g) => g.subject === "bundle")).sort();
		for (const [i, r] of runs.entries()) {
			expect(r.ran).toEqual(gates);
			expect(r.restored).toBe(true);
			const lane = join(work, `lanes/${i + 1}`);
			expect(bundleDigest(join(lane, "YEN.app"))).toBe(stage.digest.bundle);
			expect(bundleDigest(join(lane, "inputs"))).toBe(stage.digest.inputs);
		}
		expect(bundleDigest(stage.pristine.bundle)).toBe(stage.digest.bundle);
		// The reasons name no lane, so the record of a run does not show them.
		expect(runs[1]?.failed["path-names"]).toEqual(
			controls[1]?.expect["path-names"] as string[],
		);
		expect(JSON.stringify(runs)).not.toContain(work);
		// The fixture is no real app: its other gates fail, and the judge says so.
		expect(controlFindings(controls[1] as Control, runs)).toEqual([
			"composed-name: the gates did not fail for exactly its reasons",
		]);
	});

	test("refuses a copy that is not the run's", async () => {
		const { work, stage } = fixture();
		put(join(stage.pristine.bundle, "Contents/added.txt"), "x\n");
		await expect(
			runInLanes(namedControls("name-in-path"), stage, work, startLane),
		).rejects.toThrow("lane 1 (name-in-path): it ended with exit 1");
		expect(existsSync(join(work, "lanes/1/runs.json"))).toBe(false);
		expect(
			JSON.parse(readFileSync(join(work, "lanes/1/lane.json"), "utf8"))
				.controls,
		).toEqual(["name-in-path"]);
	});
});
