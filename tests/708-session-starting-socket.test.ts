import { expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";

// Every client deletes the socket of a session that refuses it, and a socket
// refuses each client until its owner listens. The library below stops a new
// session between the two calls for as long as the test wants.

const HOLD = `
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>
#include <sys/socket.h>
#include <unistd.h>

static const char *at(const char *name) {
	static char path[1024];
	snprintf(path, sizeof path, "%s/%s", getenv("HOLD_DIR"), name);
	return path;
}
static int held_listen(int fd, int backlog) {
	close(open(at("held"), O_CREAT | O_WRONLY, 0600));
	for (int i = 0; i < 20000 && access(at("go"), F_OK) != 0; i++) usleep(1000);
	return listen(fd, backlog);
}
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *with, *what; } hooks[] = {
	{ (const void *)held_listen, (const void *)listen },
};
`;

async function until(done: () => boolean): Promise<void> {
	const end = Date.now() + 20_000;
	while (!done() && Date.now() < end) await Bun.sleep(10);
	expect(done()).toBe(true);
}

describeWithZmx("a session that is starting", (sessions, zmxTest) => {
	/** Start a session that prints a word and stays, stopped before it listens. */
	const startHeld = async (id: string, word: string) => {
		const own = mkdtempSync(join(sessions.root, "hold-"));
		const library = join(own, "hold.dylib");
		const source = join(own, "hold.c");
		writeFileSync(source, HOLD);
		const built = spawnSync(
			"/usr/bin/cc",
			["-dynamiclib", "-o", library, source],
			{ encoding: "utf8" },
		);
		expect(built.status, built.stderr).toBe(0);
		const first = spawn(zmx, ["run", id, "-d", ...program(word)], {
			env: sessions.environment({
				ZMX_DIR: sessions.directory,
				ZMX_DIR_MODE: "0700",
				HOLD_DIR: own,
				DYLD_INSERT_LIBRARIES: library,
			}),
			stdio: "ignore",
		});
		const ended = new Promise<number | null>((done) =>
			first.once("exit", done),
		);
		await until(() => existsSync(join(own, "held")));
		return {
			finish: () => {
				writeFileSync(join(own, "go"), "");
				return ended;
			},
		};
	};
	const program = (word: string) => {
		const script = join(sessions.root, `${word}.sh`);
		writeFileSync(script, `echo ${word}\nexec /bin/sleep 20\n`);
		return ["exec", "/bin/sh", script];
	};
	const list = () => {
		const { status, stdout, stderr } = sessions.zmx(["ls", "--short"]);
		expect(status, stderr).toBe(0);
		return stdout.split("\n").filter(Boolean);
	};
	const shows = (id: string, word: string) =>
		until(() =>
			sessions.zmx(["history", "--vt", "--screen", id]).stdout.includes(word),
		);

	zmxTest("outlives each client that comes before it listens", async () => {
		const id = "5F6A7B8C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
		const first = await startHeld(id, "early");
		for (let i = 0; i < 3; i++) expect(list()).toEqual([]);
		expect(await first.finish()).toBe(0);
		expect(list()).toEqual([id]);
		await shows(id, "early");
		// The name it started under is gone.
		const names = readdirSync(sessions.directory);
		expect(names.filter((name) => name.startsWith("."))).toEqual([]);
	});

	zmxTest("never takes the place of one that was faster", async () => {
		const id = "6A7B8C9D-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
		const first = await startHeld(id, "slow");
		const second = sessions.zmx(["run", id, "-d", ...program("fast")]);
		expect(second.status, second.stderr).toBe(0);
		await shows(id, "fast");
		expect(await first.finish()).not.toBe(0);
		expect(list()).toContain(id);
		await shows(id, "fast");
	});
});
