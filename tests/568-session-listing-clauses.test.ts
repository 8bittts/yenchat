import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { requireGeneratedPath } from "../scripts/rebuild/lib/generated-tree";
import {
	repoRoot,
	sessionEnvironment,
	yen,
} from "./fixtures/sessions-remote-harness";

// The clauses of the local `yen sessions` contract that need a chosen answer
// from a session's own zmx build: the state words, a missing start time, a
// control character in a folder, a partial listing, and a build record that
// names nothing YEN may run. The stand-in builds follow the digest-named form
// that the app writes, so the listing helper runs them as it runs a real one.

// Each listing starts several processes, which passes 5 s beside other work.
setDefaultTimeout(60_000);

const id = (n: number) => `${String(n).repeat(8)}-2222-3333-4444-555555555555`;

let dir = "";
let listeners: { stop(force?: boolean): void }[] = [];

beforeEach(() => {
	requireGeneratedPath(
		join(repoRoot, "yen-terminal/customizations/vendor/zmx/zmx"),
		"the zmx session tests",
		"run scripts/48-vendor-zmx.sh",
	);
	// A Unix socket path caps at 104 bytes, so the folder name stays short.
	dir = mkdtempSync("/tmp/yl-");
	mkdirSync(join(dir, "bin"));
});

afterEach(() => {
	for (const l of listeners) l.stop(true);
	listeners = [];
	rmSync(dir, { recursive: true, force: true });
});

const socket = (name: string) =>
	listeners.push(
		Bun.listen({
			unix: join(dir, name),
			socket: { data: (s) => void s.end() },
		}),
	);

/** A stand-in build under its digest name; returns its path. */
function build(script: string): string {
	const digest = createHash("sha256").update(script).digest("hex");
	const path = join(dir, "bin", `zmx-${digest.slice(0, 16)}`);
	writeFileSync(path, script, { mode: 0o700 });
	return path;
}

const answers = (...rows: string[]) =>
	build(
		`#!/bin/bash\n[[ "$1" == ls ]] || { echo "$@" >> "$0.log"; [[ "$1" != kill ]] || rm -f "$ZMX_DIR/$2"; exit 0; }\nprintf '%b\\n' ${rows.map((r) => `'${r}'`).join(" ")}\n`,
	);

const record = (name: string, path: string) =>
	writeFileSync(join(dir, `${name}.zmx`), path);

function sessions(...args: string[]) {
	const r = spawnSync(yen, ["sessions", ...args], {
		encoding: "utf8",
		env: sessionEnvironment(dir, { YEN_SESSIONS_DIR: dir }),
		timeout: 50_000,
	});
	return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}

describe("the local session listing", () => {
	test("gives the state, a dash for no start time and ? for a control character", () => {
		const zmx = answers(
			`name=${id(1)}\\tclients=0\\tcreated=1700000000\\tcwd=kitty-shell-cwd://h/tmp/a\\x01b`,
			`name=${id(2)}\\tclients=1\\tcwd=/tmp/c`,
		);
		for (const n of [1, 2]) {
			socket(id(n));
			record(id(n), zmx);
		}
		const r = sessions("list", "--porcelain");
		expect(r.status, r.stderr).toBe(0);
		expect(r.stdout).toBe(
			`yen-sessions\t1\n${id(1)}\tdetached\t1700000000\t/tmp/a?b\n${id(2)}\tattached\t-\t/tmp/c\n`,
		);
		expect(sessions("ls", "--porcelain")).toEqual(r);
		expect(sessions("ls")).toEqual(sessions());
	});

	test("--help and -h print the usage and exit 0", () => {
		const help = sessions("--help");
		expect(help.status).toBe(0);
		expect(help.stdout).toStartWith("Usage:\n  yen sessions ");
		expect(sessions("-h")).toEqual(help);
	});

	test("a build that fails leaves the other sessions listed, and says so", () => {
		const good = answers(
			`name=${id(1)}\\tclients=0\\tcreated=1`,
			`name=${id(2)}\\tclients=0\\tcreated=1`,
		);
		const bad = build("#!/bin/bash\nexit 9\n");
		for (const n of [1, 2, 3]) {
			socket(id(n));
			record(id(n), n === 3 ? bad : good);
		}
		const r = sessions();
		expect(r.status).not.toBe(0);
		expect(r.stderr).toContain("Could not list persistent sessions.");
		expect(r.stdout).toMatch(new RegExp(`^${id(1)} +detached `, "m"));
		expect(r.stdout).toMatch(new RegExp(`^${id(2)} +detached `, "m"));
		expect(r.stdout).toMatch(new RegExp(`^${id(3)} +unreachable `, "m"));
	});

	test("a build record YEN did not write is unreachable, and its program never runs", () => {
		const ran = join(dir, "ran");
		const spy = `#!/bin/bash\ntouch ${ran}\n`;
		const changed = build("#!/bin/bash\nexit 0\n");
		writeFileSync(changed, spy, { mode: 0o700 });
		const outside = join(dir, "zmx-0000000000000000");
		writeFileSync(outside, spy, { mode: 0o700 });
		record(id(1), changed);
		record(id(2), outside);
		record(id(3), "not a path");
		symlinkSync(join(dir, `${id(1)}.zmx`), join(dir, `${id(4)}.zmx`));
		for (const n of [1, 2, 3, 4]) socket(id(n));
		const r = sessions("list", "--porcelain");
		expect(r.status).not.toBe(0);
		expect(r.stdout.trim().split("\n").slice(1).sort()).toEqual(
			[1, 2, 3, 4].map((n) => `${id(n)}\tunreachable\t-\t-`),
		);
		expect(existsSync(ran)).toBe(false);
	});
});

describe("one local session", () => {
	test("attach runs the session's own build, and kill removes its records", () => {
		const zmx = answers(`name=${id(1)}\\tclients=0\\tcreated=1`);
		socket(id(1));
		record(id(1), zmx);
		for (const kind of ["tty", "owner"])
			writeFileSync(join(dir, `${id(1)}.${kind}`), "x\n");
		expect(sessions("attach", id(1)).status).toBe(0);
		const ended = sessions("kill", id(1));
		expect([ended.status, ended.stdout]).toEqual([
			0,
			`Ended session ${id(1)}\n`,
		]);
		expect(readFileSync(`${zmx}.log`, "utf8")).toBe(
			`attach ${id(1)}\nkill ${id(1)}\n`,
		);
		for (const name of ["", ".tty", ".zmx", ".owner"])
			expect(existsSync(join(dir, `${id(1)}${name}`)), name).toBe(false);
	});
});
