import { expect, test } from "bun:test";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { filesOf, RECORDS } from "../scripts/rebuild/lib/guest-auto";
import {
	AUTO_DIR,
	autoFindings,
	autoRows,
	factsOf,
	refreshed,
	valuesOf,
} from "../scripts/rebuild/lib/guest-auto-check";
import { simulatedRun } from "./fixtures/automation-sim";
import { copyPins } from "./fixtures/signed-copy";

const root = join(import.meta.dir, "..");
const pins = copyPins(root);
const run = "au-script-candidate";
const files = Object.entries(RECORDS).map(([name, spec]) => ({
	path: `${AUTO_DIR}/${name}.json`,
	text: canonicalJson(simulatedRun(spec.run, pins)),
}));
const scriptPath = `${AUTO_DIR}/${run}.json`;

function findings(text: string) {
	const records = files.map((f) =>
		f.path === scriptPath ? { ...f, text } : f,
	);
	return autoFindings(records, autoRows(records), pins, []);
}

function sample(atClose: boolean, onReturn: boolean) {
	const r = simulatedRun(run, pins);
	const undo = r.seen["au-result-undo"];
	const probe = r.seen["au-result-probe"];
	if (!undo || !probe) throw new Error("Missing fixture");
	const tabs = (first: boolean, key: string) => {
		return {
			[`${key}_count`]: "3",
			[`${key}_1`]: `2|tab|au-tab|true|${undo.id_window}`,
			[`${key}_2`]: `1|tab||${first}|${undo.id_me} ${undo.id_pane}`,
			[`${key}_3`]: `1|tab||${!first}|${undo.id_tab}`,
		};
	};
	Object.assign(undo, tabs(atClose, "after_close"));
	Object.assign(probe, tabs(onReturn, "seen"));
	r.values = valuesOf("script", r.seen);
	return r;
}

test("the shipped undo job samples immediately after close and before quit", () => {
	const job = Object.entries(filesOf("script")).find(([name]) =>
		name.endsWith("/job/undo.sh"),
	)?.[1];
	expect(job).toContain(
		'put close_quit "$(ask close split "$id_quit")"\nstate after_close\nask quit',
	);
});

test("a selection change at close cannot pass as a restoration failure", () => {
	const r = sample(true, true);
	expect(r.values["saved.after-close"]).toBe(
		"-*(me pane) -(tab) + au-tab*(window)",
	);
	expect(r.values["saved.restored"]).toBe("changed at close");
	expect(findings(canonicalJson(r)).join("\n")).toContain("saved.after-close");
});

test("a change only after quit remains a failed restoration fact", () => {
	const r = sample(false, true);
	expect(r.values["saved.after-close"]).toBe(r.values["saved.windows"]);
	expect(r.values["saved.restored"]).toBe("changed");
	expect(findings(canonicalJson(r)).join("\n")).toContain(
		"saved.restored is changed, not as saved",
	);
	expect(
		factsOf("script", r.values).find((f) => f.value === "saved.restored"),
	).toMatchObject({ holds: false, control_fails: true });
});

test("a stable selection passes the restoration comparison", () => {
	const r = sample(false, false);
	expect(r.values["saved.restored"]).toBe("as saved");
	expect(findings(canonicalJson(r))).toEqual([]);
	expect(r.values["saved.never"]).toBe("changed");
	expect(
		factsOf("script", r.values).find((f) => f.value === "saved.restored"),
	).toMatchObject({ holds: true, control_fails: true });
});

test("missing, empty, incomplete and contradictory samples fail closed", () => {
	for (const change of [
		{ after_close_count: undefined },
		{ after_close_count: "0" },
		{ after_close_count: "4" },
		{ after_close_2: "1|tab||true|unknown" },
		{ close_quit: "failed" },
	]) {
		const r = sample(false, true);
		Object.assign(r.seen["au-result-undo"] ?? {}, change);
		expect(findings(canonicalJson(r)).length).toBeGreaterThan(0);
	}
});

test("returning to the original tab cannot hide a change at close", () => {
	const r = sample(true, false);
	expect(r.values["saved.seen"]).toBe(r.values["saved.windows"]);
	expect(r.values["saved.restored"]).toBe("changed at close");
	expect(findings(canonicalJson(r)).join("\n")).toContain("saved.after-close");
});

test("a stale plan fails even with a complete sample and refresh cannot supply a missing sample", () => {
	const r = sample(false, true);
	r.steps_sha256 = "0".repeat(64);
	expect(findings(canonicalJson(r)).join("\n")).toContain("other steps");
	const undo = r.seen["au-result-undo"];
	if (!undo) throw new Error("missing undo");
	for (const key of Object.keys(undo))
		if (key.startsWith("after_close_")) delete undo[key];
	const text = canonicalJson(r);
	const failures = findings(text).join("\n");
	expect(failures).toContain("other steps");
	expect(failures).toContain("after_close_count");
	expect(() => refreshed({ path: scriptPath, text })).toThrow(
		"after_close_count",
	);
});

test("three matching first-tab selections cannot prove second-tab restoration", () => {
	const r = sample(true, true);
	const undo = r.seen["au-result-undo"];
	if (!undo) throw new Error("missing undo");
	undo.saved_1 = `1|tab||true|${undo.id_me} ${undo.id_quit} ${undo.id_pane}`;
	undo.saved_2 = `1|tab||false|${undo.id_tab}`;
	const values = valuesOf("script", r.seen);
	expect(values["saved.windows"]).toBe(values["saved.after-close"]);
	expect(values["saved.after-close"]).toBe(values["saved.seen"]);
	expect(
		factsOf("script", values).find((f) => f.value === "saved.restored")?.holds,
	).toBe(false);
});

test("the closed split must be present before close and absent afterward", () => {
	for (const phase of ["saved", "after_close", "seen"]) {
		const r = sample(false, false);
		const undo = r.seen["au-result-undo"];
		const probe = r.seen["au-result-probe"];
		if (!undo || !probe) throw new Error("missing fixture");
		if (phase === "saved")
			undo.saved_1 = `1|tab||false|${undo.id_me} ${undo.id_pane}`;
		if (phase === "after_close") undo.after_close_2 += ` ${undo.id_quit}`;
		if (phase === "seen") probe.seen_2 += ` ${undo.id_quit}`;
		const values = valuesOf("script", r.seen);
		expect(
			factsOf("script", values).find((f) => f.value === "saved.restored")
				?.holds,
		).toBe(false);
	}
});
