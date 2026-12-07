// A stand-in for "the app under test" in the run-guard negative controls
// (`_docs/16-rebuild.md` → Run guards): a tiny C program inside a `.app`
// folder, compiled with the system compiler into a temporary folder. It links
// no AppKit, so started by path it opens no window and shows no Dock icon, and
// it requests no permission. It ends itself after `STUB_LIFETIME` seconds even
// when a test fails to end it.
//
// Arguments: `--socket <path>` binds and listens on a Unix socket; `--daemon`
// forks, prints the child's pid, and the parent exits so the child is
// reparented. SIGUSR1 makes it exec /bin/sleep, keeping its pid.

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const STUB_LIFETIME = 120;

const SOURCE = `#include <signal.h>
#include <stdio.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>
static void to_sleep(int s) {
  (void)s;
  char *argv[] = {"sleep", "600", 0};
  execv("/bin/sleep", argv);
  _exit(3);
}
static int listen_on(const char *path) {
  struct sockaddr_un addr;
  int fd = socket(AF_UNIX, SOCK_STREAM, 0);
  if (fd < 0 || strlen(path) >= sizeof(addr.sun_path)) return -1;
  memset(&addr, 0, sizeof(addr));
  addr.sun_family = AF_UNIX;
  strcpy(addr.sun_path, path);
  if (bind(fd, (struct sockaddr *)&addr, sizeof(addr)) != 0) return -1;
  return listen(fd, 1);
}
int main(int argc, char **argv) {
  signal(SIGUSR1, to_sleep);
  for (int i = 1; i < argc; i++) {
    if (strcmp(argv[i], "--daemon") == 0) {
      pid_t child = fork();
      if (child < 0) return 2;
      if (child > 0) { printf("%d\\n", child); fflush(stdout); _exit(0); }
      setsid();
    } else if (strcmp(argv[i], "--socket") == 0 && i + 1 < argc) {
      if (listen_on(argv[++i]) != 0) return 4;
    }
  }
  alarm(${STUB_LIFETIME});
  printf("ready\\n");
  fflush(stdout);
  for (;;) pause();
}
`;

const PLIST = (identifier: string, executable: string) =>
	`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleExecutable</key>
	<string>${executable}</string>
	<key>CFBundleIdentifier</key>
	<string>${identifier}</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>LSBackgroundOnly</key>
	<true/>
</dict>
</plist>
`;

function mustSpawn(cmd: string, args: string[]): void {
	const result = spawnSync(cmd, args, { encoding: "utf8" });
	if (result.error) throw result.error;
	if (result.status !== 0)
		throw new Error(
			`${cmd} ${args.join(" ")} exited ${result.status}: ${result.stderr}`,
		);
}

/** Compile the stub once into `dir`; returns the executable to copy into bundles. */
export function compileStub(dir: string): string {
	const source = join(dir, "stub.c");
	const binary = join(dir, "stub");
	writeFileSync(source, SOURCE);
	mustSpawn("cc", ["-O0", "-o", binary, source]);
	return binary;
}

/**
 * A `.app` folder with the stub as its main executable and the given
 * identifier, signed ad hoc with that identifier as its signing identifier.
 */
export function stubApp(
	binary: string,
	parent: string,
	name: string,
	identifier: string,
): { bundle: string; executable: string } {
	const bundle = join(parent, `${name}.app`);
	const macos = join(bundle, "Contents/MacOS");
	mkdirSync(macos, { recursive: true });
	const executable = join(macos, "stub");
	mustSpawn("cp", [binary, executable]);
	writeFileSync(join(bundle, "Contents/Info.plist"), PLIST(identifier, "stub"));
	mustSpawn("codesign", ["-s", "-", "-f", "-i", identifier, bundle]);
	return { bundle, executable };
}
