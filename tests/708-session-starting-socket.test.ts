import { expect } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describeWithZmx, zmx } from "./fixtures/local-sessions";

// A session's socket is on disk a moment before anything listens on it. A
// client that comes in that moment is refused, as by a dead session, and must
// not delete the socket: the program would run on where nobody can attach.
//
// A library in each process holds that moment open: the new session listens
// only once a client was refused, and that client goes on only once it listens.

const HOLD = `
#include <errno.h>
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
static void mark(const char *name) { close(open(at(name), O_CREAT | O_WRONLY, 0600)); }
static void await(const char *name) {
	for (int i = 0; i < 20000 && access(at(name), F_OK) != 0; i++) usleep(1000);
}
static int held_listen(int fd, int backlog) {
	mark("bound");
	await("refused");
	int result = listen(fd, backlog);
	mark("listening");
	return result;
}
static int told_connect(int fd, const struct sockaddr *address, socklen_t length) {
	int result = connect(fd, address, length), code = errno;
	if (result != 0 && code == ECONNREFUSED) {
		mark("refused");
		await("listening");
	}
	errno = code;
	return result;
}
__attribute__((used, section("__DATA,__interpose"))) static struct { const void *with, *what; } hooks[] = {
	{ (const void *)held_listen, (const void *)listen },
	{ (const void *)told_connect, (const void *)connect },
};
`;

describeWithZmx("a session that starts", (sessions, zmxTest) => {
	const library = join(sessions.root, "hold.dylib");
	const held = {
		ZMX_DIR: sessions.directory,
		ZMX_DIR_MODE: "0700",
		HOLD_DIR: sessions.root,
		DYLD_INSERT_LIBRARIES: library,
	};

	zmxTest(
		"keeps its socket when a client comes before it listens",
		async () => {
			const source = join(sessions.root, "hold.c");
			writeFileSync(source, HOLD);
			const built = spawnSync(
				"/usr/bin/cc",
				["-dynamiclib", "-o", library, source],
				{ encoding: "utf8" },
			);
			expect(built.status, built.stderr).toBe(0);

			const id = "5F6A7B8C-0A4E-4F5A-9B8C-1D2E3F4A5B6C";
			const first = spawn(zmx, ["run", id, "-d", "/bin/sleep", "20"], {
				env: sessions.environment(held),
				stdio: "ignore",
			});
			const started = new Promise((done) => first.on("exit", done));
			for (
				const end = Date.now() + 20_000;
				Date.now() < end;
				await Bun.sleep(5)
			)
				if (existsSync(join(sessions.root, "bound"))) break;
			expect(existsSync(join(sessions.root, "bound"))).toBe(true);

			const second = sessions.zmx(["ls", "--short"], held);
			expect(existsSync(join(sessions.root, "refused"))).toBe(true);
			expect(await started).toBe(0);
			expect(second.stdout.trim()).toBe(id);
			expect(existsSync(join(sessions.directory, id))).toBe(true);
			expect(sessions.zmx(["ls", "--short"]).stdout.trim()).toBe(id);
		},
	);
});
