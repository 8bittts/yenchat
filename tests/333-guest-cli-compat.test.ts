import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	COMPAT_FIXTURE,
	COMPAT_FIXTURES,
	COMPAT_MANAGED_KEYS,
	COMPAT_PLAN,
	COMPAT_SHOWN,
	configScript,
	fixtureBytes,
	fixtureManifest,
	fixturesScript,
	INVALID_KEY,
	launchScript,
	PARITY_PLAN,
	planSha256,
	prepareLaunchScript,
} from "../scripts/rebuild/lib/guest-cli";
import {
	CLI_COMPAT,
	type CliRecord,
	COMPAT_ROW,
	checkFindings,
	compatFactFindings,
	compatIntegrityFindings,
	compatOutcome,
	compatRowWrite,
} from "../scripts/rebuild/lib/guest-cli-check";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";

const ROOT = join(import.meta.dir, "..");
const SETTINGS =
	"yen-terminal/overlays/macos/Sources/Features/Settings/SettingsController.swift";
const RETIRED_KEY = "shell-integration-features";
const reference = JSON.parse(
	readFileSync(join(ROOT, "rebuild/reference.json"), "utf8"),
) as { app: { commit: string } };
const parity = JSON.parse(
	readFileSync(join(ROOT, "rebuild/guest/cli/cli-parity.json"), "utf8"),
) as CliRecord;
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** The keys of the Settings table that reads and writes config.yen (`managedConfigSettings`). */
function managedKeys(swift: string): string[] {
	const start = swift.indexOf(
		"managedConfigSettings: [ManagedConfigSetting] = [",
	);
	const end = swift.indexOf("managedConfigSettingsByKey", start);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	const table = swift.slice(start, end);
	const keys = [
		...table.matchAll(/(?:\.value\(\s*|key:\s*|\(\s*)"([a-z][a-z0-9-]*)"/g),
	].map((m) => m[1] as string);
	return [...new Set(keys)].sort();
}

const mainText = () => {
	const f = COMPAT_FIXTURES.find((x) => x.id === COMPAT_FIXTURE);
	const file = f?.files.find((x) => x.name === f.main);
	if (!file) throw new Error("no main file");
	return fixtureBytes(file).toString("utf8");
};

describe("the 1.313 config fixture", () => {
	test("holds a line for every key the release's Settings table manages, and this tree manages all but the retired one", () => {
		const head = managedKeys(readFileSync(join(ROOT, SETTINGS), "utf8"));
		const shown = spawnSync(
			"git",
			["show", `${reference.app.commit}:${SETTINGS}`],
			{ cwd: ROOT, encoding: "utf8" },
		);
		expect(shown.status).toBe(0);
		const release = managedKeys(shown.stdout);
		expect(release.length).toBeGreaterThan(15);
		// The release wrote this key on each save; this tree leaves it to the user.
		expect(release).toContain(RETIRED_KEY);
		expect(head).toEqual(release.filter((key) => key !== RETIRED_KEY));
		expect([...COMPAT_MANAGED_KEYS].sort()).toEqual(release);
		const lines = mainText().split("\n");
		for (const key of COMPAT_MANAGED_KEYS)
			expect([key, lines.some((l) => l.startsWith(`${key} = `))]).toEqual([
				key,
				true,
			]);
	});

	test("holds a theme line, a keybind table, an include of its own file and one invalid line", () => {
		const lines = mainText().split("\n");
		expect(lines.filter((l) => l.startsWith("theme = "))).toEqual([
			"theme = Nord",
		]);
		expect(
			lines.filter((l) => l.startsWith("keybind = ")).length,
		).toBeGreaterThanOrEqual(3);
		const include = lines.filter((l) => l.startsWith("config-file = "));
		expect(include.length).toBe(1);
		const names = COMPAT_FIXTURES[0]?.files.map((f) => f.name) ?? [];
		expect(names).toContain(String(include[0]).split("/").pop() ?? "");
		expect(lines).toContain(`${INVALID_KEY} = 1`);
		// A reader that stops at the invalid line loses the lines after it.
		const at = lines.indexOf(`${INVALID_KEY} = 1`);
		expect(lines.indexOf(String(include[0]))).toBeGreaterThan(at);
		expect(
			lines.findLastIndex((l) => l.startsWith("keybind = ")),
		).toBeGreaterThan(at);
		// The background image the fixture names is one of its files, and a PNG.
		const image = lines.find((l) => l.startsWith("background-image = "));
		const png = COMPAT_FIXTURES[0]?.files.find(
			(f) => f.name === String(image).split("/").pop(),
		);
		expect(png && fixtureBytes(png).subarray(1, 4).toString()).toBe("PNG");
	});

	test("is a plan of its own, so the committed parity records keep their plan", () => {
		expect(planSha256()).toBe(parity.plan_sha256);
		expect(planSha256(PARITY_PLAN)).toBe(parity.plan_sha256);
		expect(planSha256(COMPAT_PLAN)).not.toBe(parity.plan_sha256);
		expect(COMPAT_PLAN.commands).toEqual([]);
		expect(COMPAT_PLAN.launches).toEqual([COMPAT_FIXTURE]);
		expect(PARITY_PLAN.fixtures.map((f) => f.id)).not.toContain(COMPAT_FIXTURE);
	});

	test("the guest scripts place and prove the compat files", () => {
		const files = fixtureManifest(COMPAT_FIXTURES);
		expect(files.map((f) => f.name).sort()).toEqual(
			["config.yen", "extra.yen", "wallpaper.png"].sort(),
		);
		const fx = fixturesScript("0".repeat(64), COMPAT_FIXTURES);
		expect(fx).toContain(`echo "fx_files_checked=${files.length}"`);
		for (const f of files) expect(fx).toContain(f.sha256);
		const cfg = configScript("release", COMPAT_FIXTURES);
		expect(cfg).toContain(
			`+validate-config --config-file=/Users/Shared/yen-run/cli/hv-release-${COMPAT_FIXTURE}/.config/yen/config.yen`,
		);
		expect(cfg).toContain("+show-config --no-pager");
		expect(prepareLaunchScript("candidate", COMPAT_FIXTURE)).toContain(
			`/fx/${COMPAT_FIXTURE}/config.yen`,
		);
		expect(launchScript("candidate", COMPAT_FIXTURE)).toContain(
			`marker=cli-launch-candidate-${COMPAT_FIXTURE}`,
		);
	});
});

const stream = (text: string) => ({
	size: Buffer.byteLength(text),
	sha256: sha(text),
	normalized_sha256: sha(text),
	text,
	text_omitted: null,
});
const result = (exit: number, out: string) => ({
	exit,
	timed_out: false,
	seconds: 0.2,
	installer_seen: false,
	stdout: stream(out),
	stderr: stream(""),
});
const SHOW = `${COMPAT_SHOWN.join("\n")}\n`;
const VALIDATE = `$HOME/.config/yen/config.yen:20:${INVALID_KEY}: unknown field\n`;

/** A compat record made from the committed parity run: its pins, steps and the valid launch, with the compat fixture's results. */
function compatRecord(): CliRecord {
	const r = structuredClone(parity);
	const renamed = (name: string) =>
		name.replace(
			/^cli-launch-(release|candidate)-valid$/,
			`cli-launch-$1-${COMPAT_FIXTURE}`,
		);
	r.plan_sha256 = planSha256(COMPAT_PLAN);
	r.id = "cli-compat";
	r.commands = {};
	r.steps = (
		parity.steps as { name: string; markers: Record<string, string> }[]
	)
		.filter(
			(s) => !s.name.startsWith("cli-launch-") || s.name.endsWith("-valid"),
		)
		.map((s) =>
			s.name === "cli-fixtures"
				? {
						...s,
						markers: {
							...s.markers,
							fx_files_checked: String(fixtureManifest(COMPAT_FIXTURES).length),
						},
					}
				: { ...s, name: renamed(s.name) },
		);
	const per = { validate: result(1, VALIDATE), show: result(0, SHOW) };
	r.fixtures = {
		[COMPAT_FIXTURE]: {
			release: structuredClone(per),
			candidate: structuredClone(per),
		},
	};
	r.launches = {
		[COMPAT_FIXTURE]: structuredClone(parity.launches.valid),
	} as CliRecord["launches"];
	r.differences = [];
	return r;
}

describe("the compat judge", () => {
	const pins = readPins(ROOT);
	const integrity = (r: CliRecord) =>
		compatIntegrityFindings(JSON.stringify(r), pins, []);

	test("a sound record of the plan has no finding, and the row passes on it", () => {
		const r = compatRecord();
		expect(integrity(r)).toEqual([]);
		expect(compatFactFindings(r)).toEqual([]);
		const o = compatOutcome(r, []);
		expect(o.status).toBe("pass");
		expect(o.evidence).toBe("executed");
		expect(o.candidate_evidence).toBe(CLI_COMPAT);
	});

	test("a broken fact keeps the row pending with the finding in its notes", () => {
		const cases: [string, (r: CliRecord) => void, RegExp][] = [
			[
				"other show output",
				(r) => {
					const s = r.fixtures[COMPAT_FIXTURE]?.candidate.show;
					if (s) s.stdout = stream(`${SHOW}font-size = 16\n`);
				},
				/prints other values on the two apps/,
			],
			[
				"a missing line",
				(r) => {
					for (const app of ["release", "candidate"] as const) {
						const s = r.fixtures[COMPAT_FIXTURE]?.[app].show;
						if (s) s.stdout = stream(SHOW.replace(`${COMPAT_SHOWN[3]}\n`, ""));
					}
				},
				/does not print click-repeat-interval = 300/,
			],
			[
				"an invalid line accepted",
				(r) => {
					const v = r.fixtures[COMPAT_FIXTURE]?.release.validate;
					if (v) Object.assign(v, result(0, ""));
				},
				/release: \+validate-config exited 0, not 1/,
			],
			[
				"a second error",
				(r) => {
					const v = r.fixtures[COMPAT_FIXTURE]?.candidate.validate;
					if (v)
						Object.assign(
							v,
							result(
								1,
								`${VALIDATE}$HOME/.config/yen/config.yen:3:scrollbar: invalid value\n`,
							),
						);
				},
				/candidate: \+validate-config reports more than the invalid line/,
			],
			[
				"a launch that died",
				(r) => {
					const l = r.launches[COMPAT_FIXTURE]?.candidate.result;
					if (l) Object.assign(l, { alive_at_end: false, outcome: "died" });
				},
				/candidate: the launch died/,
			],
		];
		for (const [name, breakIt, finding] of cases) {
			const r = compatRecord();
			breakIt(r);
			const facts = compatFactFindings(r);
			expect([name, facts.some((f) => finding.test(f))]).toEqual([name, true]);
			const o = compatOutcome(r, []);
			expect([name, o.status]).toEqual([name, "pending"]);
			expect(o.candidate_evidence).toBeNull();
			expect(String(o.notes)).toContain(facts[0] as string);
		}
	});

	test("a record of another plan fails the record check and keeps the row pending", () => {
		const r = compatRecord();
		r.plan_sha256 = parity.plan_sha256;
		const found = integrity(r);
		expect(found).toContain(`${CLI_COMPAT}: a record of another plan`);
		expect(compatOutcome(r, found).status).toBe("pending");
	});

	test("with no compat record the row waits for the run, and the committed row is the writer's", () => {
		const o = compatOutcome(null, []);
		expect(o.status).toBe("pending");
		expect(o.evidence).toBe("source-inspected");
		expect(String(o.notes)).toContain(`waits for ${CLI_COMPAT}`);
		expect(String(o.notes)).toContain("98-guest-cli.ts --run --compat");
		const [path, text] = compatRowWrite(ROOT);
		expect(path).toBe("rebuild/rows/inventory-acceptance.jsonl");
		expect(text).toBe(readFileSync(join(ROOT, path), "utf8"));
		const row = text
			.split("\n")
			.filter(Boolean)
			.map((l) => JSON.parse(l) as { id: string; status: string })
			.find((x) => x.id === COMPAT_ROW);
		expect(row?.status).toBe("pending");
		expect(checkFindings(ROOT, []).findings).toEqual([]);
	});
});
