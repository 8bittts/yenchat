import { afterAll, beforeEach, expect, test } from "bun:test";
import {
	cpSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type Row, sha256 } from "../scripts/lib/rebuild-data";
import {
	HAND_RECORD,
	readHandRecord,
} from "../scripts/rebuild/lib/hand-record";
import { GATES_RECORD } from "../scripts/rebuild/lib/release-gates";

const root = mkdtempSync(join(tmpdir(), "yen-reopen-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const source = join(import.meta.dir, "..");
for (const path of ["scripts/rebuild", "scripts/lib", "rebuild"])
	cpSync(join(source, path), join(root, path), { recursive: true });
for (const path of [
	".git",
	"_docs",
	"tests",
	"public",
	"yen-terminal",
	"scripts/06-verify-download-links.sh",
	"scripts/manual",
	"scripts/native",
])
	symlinkSync(join(source, path), join(root, path));
const gates = join(root, GATES_RECORD);
writeFileSync(join(root, "image"), "fixture");
writeFileSync(
	gates,
	JSON.stringify({
		...JSON.parse(readFileSync(gates, "utf8")),
		image_sha256: sha256("fixture"),
	}),
);
const live = join(root, "rebuild/rows");
const open = join(root, "open-rows");
const emptyRecord = () =>
	writeFileSync(
		join(root, HAND_RECORD),
		JSON.stringify({ image_sha256: sha256("fixture"), seen: {}, ran: {} }),
	);
// The checkout's own rows may already hold what a person saw.
emptyRecord();
if (run().exit !== 0) throw new Error("the rows did not open");
cpSync(live, open, { recursive: true });
beforeEach(() => {
	cpSync(open, live, { recursive: true });
	emptyRecord();
});

function run(...args: string[]) {
	const result = Bun.spawnSync(
		[
			process.execPath,
			"scripts/rebuild/124-row-waits.ts",
			...args,
			...(args.includes("--image") ? [] : ["--image", "image"]),
		],
		{ cwd: root },
	);
	return { exit: result.exitCode, error: result.stderr.toString() };
}

function row(set: string, id: string) {
	const rows = readFileSync(
		join(root, "rebuild/rows", `entry-${set}.jsonl`),
		"utf8",
	)
		.trim()
		.split("\n");
	return rows.map((line) => JSON.parse(line) as Row).find((r) => r.id === id);
}

test("reopens a credited row on the same image and keeps a failed retry open", () => {
	const id = "EWS-login-item";
	const read = () => row("workspace", id);
	const before = read()?.waits_for;
	expect(
		run("--seen", "step 2", "--but", "ESS-default-on-in-release-identity"),
	).toEqual({ exit: 0, error: "" });
	expect(read()?.status).toBe("pass");
	writeFileSync(join(root, "other"), "another image");
	expect(run("--reopen", id, "--image", "other").error).toContain(
		"not the one of the release gates",
	);
	expect(readHandRecord(root)?.seen[id]).toBeDefined();
	expect(run("--reopen", id)).toEqual({ exit: 0, error: "" });
	expect(read()?.waits_for).toEqual(before);
	expect(read()?.status).toBe("pending");
	expect(readHandRecord(root)?.seen[id]).toBeUndefined();
	expect(row("workspace", "EWS-settings-toggle")?.status).toBe("pass");
	expect(
		run("--seen", "step 2", "--but", `${id},ESS-default-on-in-release-identity`)
			.exit,
	).toBe(0);
	expect(read()?.status).toBe("pending");
	expect(run("--reopen", id).exit).toBe(1);
}, 30000);

for (const mode of ["--check", "--release"])
	test(`${mode} rejects writes before recording any observation`, () => {
		const before = readHandRecord(root);
		expect(run(mode, "--seen", "step 9").error).toContain("read-only");
		expect(readHandRecord(root)).toEqual(before);
	});

test("recomputes the guest judgment after a contradiction", () => {
	const id = "ESS-end-all-sessions";
	const read = () => row("sessions", id);
	const before = read()?.waits_for;
	expect(run("--seen", "step 9").exit).toBe(0);
	expect(read()?.status).toBe("pass");
	expect(run("--reopen", id).exit).toBe(0);
	expect(read()?.status).toBe("pending");
	expect(read()?.candidate_evidence).toBeNull();
	expect(run("--check")).toEqual({ exit: 0, error: "" });
	expect(read()?.waits_for).toEqual(before);
}, 30000);

test("a human note cannot replace the crash scan or an undated observation", () => {
	const record = readHandRecord(root);
	if (!record) throw new Error("missing fixture");
	const login = "EWS-login-item";
	const scan = "EPV-crash-free";
	const wait = row("workspace", login)?.waits_for;
	if (!Array.isArray(wait) || wait.length !== 1)
		throw new Error("missing wait");
	record.seen[login] = { [wait[0]]: "" };
	record.seen[scan] = {
		"run scripts/manual/12-check-recent-crashes.sh": "2026-12-23",
	};
	writeFileSync(join(root, HAND_RECORD), JSON.stringify(record));
	expect(run()).toEqual({ exit: 0, error: "" });
	expect([
		row("privacy", scan)?.status,
		row("workspace", login)?.status,
	]).toEqual(["pending", "pending"]);
});

test("takes back a run that failed later", () => {
	const scan = "scripts/manual/12-check-recent-crashes.sh";
	const waits = () => row("privacy", "EPV-crash-free")?.waits_for;
	const before = waits();
	expect(before).toContain(`run ${scan}`);
	const log = (found: string) =>
		`HAND|${scan}|image_sha256=${sha256("fixture")}|target=installed\nScanned 0 .ips and 1 .yencrash file(s) from the last 7 days\n${found}\nexit=0\n`;
	writeFileSync(
		join(root, "good"),
		log("✓ No new YEN crash reports found (last 7 days)"),
	);
	writeFileSync(join(root, "bad"), log("! New YEN crash reports: 1"));
	expect(run("--ran", scan, "--log", "good")).toEqual({ exit: 0, error: "" });
	expect(waits() ?? []).not.toContain(`run ${scan}`);
	expect(run("--ran", scan, "--log", "bad").exit).toBe(1);
	expect(run("--reopen", scan)).toEqual({ exit: 0, error: "" });
	expect(waits()).toEqual(before);
	expect(run("--reopen", scan).exit).toBe(1);
}, 30000);
