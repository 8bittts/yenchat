import { expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	chmodSync,
	closeSync,
	constants,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";
import { yen } from "./fixtures/sessions-remote-harness";

// `yen sessions` against the real vendored zmx in a throwaway socket directory:
// it lists only pane (UUID) sessions, attaches to one, ends one with the build its
// record names, and refuses ids it cannot act on.

const ATTACH_STATUS = join(import.meta.dir, "fixtures/attach-status.py");
const paneID = "6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C";

describeWithZmx("yen sessions", (sessions, test) => {
	const { directory } = sessions;

	/** Record these lines as the zmx build that a session belongs to. */
	function recordBuild(id: string, script: string): string {
		const digest = createHash("sha256").update(script).digest("hex");
		const binary = join(directory, "bin", `zmx-${digest.slice(0, 16)}`);
		mkdirSync(join(directory, "bin"), { recursive: true });
		writeFileSync(binary, script, { mode: 0o700 });
		writeFileSync(join(directory, `${id}.zmx`), binary);
		return binary;
	}

	test("reports a listing failure for an unreadable session directory", () => {
		chmodSync(directory, 0);
		try {
			const result = sessions.yen([]);
			expect(result.status).not.toBe(0);
			expect(result.stderr.trim()).not.toBe("");
			expect(result.stdout).not.toContain("No persistent sessions.");
		} finally {
			chmodSync(directory, 0o700);
		}
	});

	test("discovers incompatible sessions alongside sessions without a build record", () => {
		const oldID = "DDDDDDDD-2222-3333-4444-555555555555";
		// Before the listener: this process cannot answer while it waits for zmx.
		sessions.start(paneID, "sleep", "120");
		// The current client cannot speak to this socket. The recorded client
		// understands it and rejects a query that includes another build's socket.
		const listener = Bun.listen({
			unix: join(directory, oldID),
			socket: {
				data(socket) {
					socket.end();
				},
			},
		});
		const client = [
			"#!/bin/bash",
			"set -eu",
			'[[ "$1" == ls ]]',
			`[[ -S "$ZMX_DIR/${oldID}" ]]`,
			`[[ ! -S "$ZMX_DIR/${paneID}" ]]`,
			`printf 'name=%s\\tclients=0\\tcreated=1\\n' ${oldID}`,
		].join("\n");
		const binary = recordBuild(oldID, client);
		try {
			const result = sessions.yen([]);
			expect(result.status, result.stderr).toBe(0);
			for (const id of [oldID, paneID]) {
				expect(
					result.stdout.match(new RegExp(`^${id}\\s+detached\\s`, "gm")),
				).toHaveLength(1);
			}
			chmodSync(binary, 0o600);
			const partial = sessions.yen([]);
			expect(partial.status).not.toBe(0);
			expect(partial.stdout).toMatch(
				new RegExp(`^${oldID}\\s+unreachable\\s`, "m"),
			);
			expect(partial.stdout).toMatch(
				new RegExp(`^${paneID}\\s+detached\\s`, "m"),
			);
		} finally {
			listener.stop(true);
			sessions.zmx(["kill", paneID]);
		}
	});

	test("prints a versioned tab-separated listing with --porcelain", () => {
		expect(sessions.yen(["list", "--porcelain"]).stdout).toBe(
			"yen-sessions\t1\n",
		);
		sessions.start(paneID, "sleep", "120");
		try {
			const result = sessions.yen(["list", "--porcelain"]);
			expect(result.status, result.stderr).toBe(0);
			const [header, ...rows] = result.stdout.trimEnd().split("\n");
			expect(header).toBe("yen-sessions\t1");
			expect(rows).toHaveLength(1);
			const [id, state, started, directory, ...rest] = (rows[0] ?? "").split(
				"\t",
			);
			expect([id, state, rest]).toEqual([paneID, "detached", []]);
			expect(started).toMatch(/^\d+$/);
			expect(Math.abs(Number(started) - Date.now() / 1000)).toBeLessThan(120);
			// An absolute path, never the ~ the table shows.
			expect(directory).toStartWith("/");
		} finally {
			sessions.zmx(["kill", paneID]);
		}
	});

	test("removes a refused socket once it is too old to belong to a session that is starting", () => {
		const socket = join(directory, "11111111-2222-3333-4444-555555555555");
		const bound = spawnSync("python3", [
			"-I",
			"-c",
			"import socket, sys; s = socket.socket(socket.AF_UNIX); s.bind(sys.argv[1]); s.close()",
			socket,
		]);
		expect(bound.status).toBe(0);
		// zmx binds before it listens, so a new session refuses for a moment too.
		// Without its socket nobody could attach to it again.
		expect(sessions.yen([]).status).toBe(0);
		expect(existsSync(socket)).toBe(true);

		const minuteAgo = Date.now() / 1000 - 60;
		utimesSync(socket, minuteAgo, minuteAgo);
		const result = sessions.yen([]);
		expect(result.status).toBe(0);
		expect(result.stdout).toContain("unreachable");
		expect(existsSync(socket)).toBe(false);
	});

	test("lists pane sessions, ends one, and refuses unusable ids", () => {
		expect(sessions.yen([]).stdout.trim()).toBe("No persistent sessions.");

		sessions.start(paneID, "sleep", "120");
		sessions.start("scratch", "sleep", "120");
		// The record points at the build to use; here the vendored binary itself.
		writeFileSync(join(directory, `${paneID}.zmx`), `${zmx}\n`);
		writeFileSync(
			join(directory, `${paneID}.owner`),
			"com.yenchat.yen\n/Applications/YEN.app\n4001\n",
		);

		const listed = sessions.yen([]);
		expect(listed.status).toBe(0);
		expect(listed.stdout).toMatch(new RegExp(`^${paneID}\\s+detached\\s`, "m"));
		// A session not named by a pane UUID is not YEN's to show.
		expect(listed.stdout).not.toContain("scratch");

		const bad = sessions.yen(["kill", "scratch"]);
		expect(bad.status).toBe(2);
		expect(bad.stderr).toContain("is not a session id");

		const ended = sessions.yen(["kill", paneID]);
		expect(ended.status, ended.stderr).toBe(0);
		expect(ended.stdout).toContain(`Ended session ${paneID}`);
		expect(existsSync(join(directory, `${paneID}.zmx`))).toBe(false);
		expect(existsSync(join(directory, `${paneID}.owner`))).toBe(false);
		expect(sessions.yen([]).stdout.trim()).toBe("No persistent sessions.");

		const missing = sessions.yen(["attach", paneID]);
		expect(missing.status).toBe(1);
		expect(missing.stderr).toContain(`no session ${paneID}`);
		expect(existsSync(join(directory, paneID))).toBe(false);
	});

	/** The status of `yen sessions attach` in a terminal where Return is pressed. */
	function attachStatus(id: string): number | null {
		return spawnSync(
			"python3",
			["-I", ATTACH_STATUS, yen, "sessions", "attach", id],
			{ env: sessions.environment({ YEN_SESSIONS_DIR: directory }) },
		).status;
	}

	test("attach ends as zmx does: with 0 once the shell inside ends, whatever its status", () => {
		const id = "FFFFFFFF-3333-4444-5555-666666666666";
		const script = join(sessions.root, "exit-3.sh");
		writeFileSync(script, "read -r line\nexit 3\n");
		sessions.start(id, "exec", "/bin/sh", script);
		expect(attachStatus(id)).toBe(0);
		expect(sessions.ended(id)).toBe(true);
	});

	test("attach ends with the status of a zmx that fails", () => {
		sessions.start(paneID, "sleep", "120");
		recordBuild(
			paneID,
			`#!/bin/bash\n[[ "$*" == "attach ${paneID}" ]] && exit 7\nexit 9\n`,
		);
		try {
			expect(attachStatus(paneID)).toBe(7);
		} finally {
			sessions.zmx(["kill", paneID]);
		}
	});

	// The app holds the inner pty open for its password check
	// (yen_session.zig), and a pty that is still open reports no end of file.
	test("a session ends with its shell while another process holds its pty open", () => {
		const id = "EEEEEEEE-3333-4444-5555-666666666666";
		const socket = join(directory, id);
		sessions.start(id, "true");
		const tty = readFileSync(`${socket}.tty`, "utf8").trim();
		expect(tty).toStartWith("/dev/tty");
		const held = openSync(
			tty,
			constants.O_RDONLY | constants.O_NOCTTY | constants.O_NONBLOCK,
		);
		try {
			expect(existsSync(socket)).toBe(true);
			sessions.zmx(["run", id, "-d", "exit"]);
			expect(sessions.ended(id)).toBe(true);
		} finally {
			closeSync(held);
		}
	});
});
