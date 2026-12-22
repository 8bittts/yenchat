import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	caseOf,
	caseScript,
	PATH_CASES,
	PATH_KIND,
	PATH_RUN,
	PATH_ZSHRC,
	type PathRecord,
	pathFacts,
	pathFindings,
	pathPlanSha256,
	prepareScript,
} from "../scripts/rebuild/lib/guest-config-path";
import { APP_PATH } from "../scripts/rebuild/lib/guest-run";
import { readPins } from "../scripts/rebuild/lib/guest-survival-check";

// EWS-config-path: the terminal uses the font size of `~/.config/yen/config`
// and never the one of a Ghostty path (`_docs/16-rebuild.md` → Config files in
// the guest). The guest is not here, so the judgment is held to readings of
// each fault, and the scripts to what a shell says of them.

const ROOT = join(import.meta.dir, "..");
const pins = readPins(ROOT);
// A socket path is at most 103 bytes, so the folder is not in the long temp folder.
const scratch = mkdtempSync("/tmp/yen-648-");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

const GOOD = {
	none: "30x16",
	"support-14": "33x17",
	"support-30": "70x36",
	ghostty: "30x16",
	both: "33x17",
};
const record = (cells: Partial<typeof GOOD> = {}): PathRecord => ({
	id: PATH_RUN,
	kind: PATH_KIND,
	finished: true,
	plan_sha256: pathPlanSha256(),
	candidate: {
		commit: pins.candidate.commit,
		executable_sha256: pins.candidate.executable_sha256,
		tar_sha256: pins.candidate.tar_sha256,
	},
	installed_exe_sha256: pins.candidate.executable_sha256,
	cleanup: { deleted: true },
	cases: Object.fromEntries(
		Object.entries({ ...GOOD, ...cells }).map(([name, cell]) => [
			name,
			{
				cell,
				ended: "term",
				files:
					name.startsWith("support") || name === "none" ? "none" : "unchanged",
				from_installed: true,
			},
		]),
	),
});
const held = (r: PathRecord) =>
	pathFacts(r)
		.filter((f) => f.holds)
		.map((f) => f.fact);

describe("the readings", () => {
	test("prove the 3 facts when each file does what it must", () => {
		expect(Object.keys(PATH_CASES).sort()).toEqual(Object.keys(GOOD).sort());
		expect(pathFindings(record(), pins)).toEqual([]);
		expect(held(record())).toEqual([
			"reads-yen-config",
			"ignores-ghostty",
			"files-unchanged",
		]);
	});

	test("do not when the app reads a Ghostty path, or not its own", () => {
		expect(held(record({ ghostty: "70x36" }))).not.toContain("ignores-ghostty");
		expect(held(record({ both: "70x36" }))).not.toContain("reads-yen-config");
		expect(held(record({ both: "30x16" }))).not.toContain("reads-yen-config");
	});

	test("prove no size when 14, 30 and the default look the same, or a pane was silent", () => {
		expect(held(record({ none: "33x17", ghostty: "33x17" }))).toEqual([
			"files-unchanged",
		]);
		expect(held(record({ "support-14": "none", both: "none" }))).toEqual([
			"files-unchanged",
		]);
	});

	test("do not when a launch wrote to a user's file", () => {
		const r = record();
		r.cases.both = { ...record().cases.both, files: "changed" } as never;
		expect(held(r)).toEqual(["reads-yen-config", "ignores-ghostty"]);
	});

	test("count only from the pinned candidate, run to its end by this plan", () => {
		const bad: Partial<PathRecord>[] = [
			{ plan_sha256: "0" },
			{ finished: false },
			{ cleanup: { deleted: false } },
			{ installed_exe_sha256: "0" },
			{ candidate: { ...record().candidate, tar_sha256: "0" } },
			{ cases: { ...record().cases, both: caseOf(new Map()) } },
		];
		for (const change of bad)
			expect(pathFindings({ ...record(), ...change }, pins)).toHaveLength(1);
	});
});

describe("the guest's scripts", () => {
	test("are shell, and each case writes the sizes that it names", () => {
		for (const text of [
			prepareScript(),
			...Object.keys(PATH_CASES).map((name) => caseScript(name)),
		])
			expect(spawnSync("/bin/sh", ["-n"], { input: text }).status).toBe(0);
		const both = caseScript("both");
		expect(both.match(/font-size = 30/g)).toHaveLength(2);
		expect(both.match(/font-size = 14/g)).toHaveLength(1);
		expect(both).toContain(`open -a "${APP_PATH}"`);
		expect(() => caseScript("other")).toThrow("unsafe case");
	});

	test("the pane writes down the cell that the engine reports", () => {
		const dir = join(scratch, "cell");
		mkdirSync(dir);
		const own = PATH_ZSHRC.replace(/"[^"]*\/config-path\//g, `"${dir}/`);
		expect(own).not.toBe(PATH_ZSHRC);
		const shell = spawnSync("/bin/zsh", ["-f", "-c", own], {
			input: "\x1b[6;33;17t",
			encoding: "utf8",
		});
		expect(shell.stdout).toBe("\x1b[16t");
		expect(readFileSync(join(dir, "cell"), "utf8")).toBe("33x17\n");
	});
});

test("the Macs of the sitting refuse as real ones do, and none has a real address", () => {
	const app = join(scratch, "YEN.app");
	const bin = join(app, "Contents/Resources/bin");
	mkdirSync(bin, { recursive: true });
	const put = (name: string, text: string) => {
		writeFileSync(join(bin, name), text);
		chmodSync(join(bin, name), 0o755);
	};
	put(
		"zmx",
		`#!/usr/bin/python3\nimport os,socket,sys\ns=socket.socket(socket.AF_UNIX); s.bind(os.environ["ZMX_DIR"]+"/"+sys.argv[2])\n`,
	);
	put("yen", '#!/bin/sh\necho "$HOME $*"\n');
	const text = readFileSync(
		join(ROOT, "scripts/rebuild/lib/sitting-hosts.sh"),
		"utf8",
	);
	const home = join(scratch, "yh");
	const make = () =>
		spawnSync("/bin/bash", ["-s", "--", home, app], {
			input: text,
			encoding: "utf8",
		});
	const made = make();
	expect(made.stderr).toBe("");
	expect(made.stdout.trim()).toBe(
		`--env YEN_TAILSCALE_BIN=${home}/tailscale --env YEN_SSH_BIN=${home}/ssh --env YEN_REMOTE_APP=${home}/Applications/YEN.app`,
	);
	const peers = Object.values(
		JSON.parse(spawnSync(join(home, "tailscale")).stdout.toString()).Peer,
	) as { HostName: string; TailscaleIPs: string[] }[];
	const ssh = (address: string) =>
		spawnSync(
			join(home, "ssh"),
			[
				"-T",
				"--",
				address,
				`${home}/Applications/YEN.app/Contents/Resources/bin/yen sessions list`,
			],
			{ encoding: "utf8" },
		);
	expect(
		peers.map((p) => {
			const { status, stdout, stderr } = ssh(p.TailscaleIPs[0] ?? "");
			return [p.HostName, p.TailscaleIPs, status, (stdout + stderr).trim()];
		}),
	).toEqual([
		["Loop Mac", ["192.0.2.10"], 0, `${home} sessions list`],
		["Trust Mac", ["192.0.2.11"], 255, "Host key verification failed."],
		["Key Mac", ["192.0.2.12"], 255, "Permission denied (publickey)."],
		[
			"Approve Mac",
			["192.0.2.13"],
			255,
			"# Tailscale SSH requires an additional check.",
		],
		["Broken Mac", ["192.0.2.14"], 1, "broken"],
	]);
	// A second run never writes into a folder that exists.
	expect(make().status).not.toBe(0);
});
