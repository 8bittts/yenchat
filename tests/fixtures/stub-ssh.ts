import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stand-in `ssh` for the tests of the guest generators: no connection is
 * made. It writes each remote command to `<dir>/log` and answers it as a guest
 * host with a stopped `yen-ref-base` would. `STUB_FAIL` names what goes wrong:
 * a word below, a step that fails, or `hang-<step>` for one that never ends.
 * A guest script that is no session probe answers by the words in it.
 */
const STUB_SSH = `#!/bin/sh
for remote; do :; done
printf '%s\\n' "$remote" >> "$STUB_DIR/log"
fails() { case " $STUB_FAIL " in *" $1 "*) return 0 ;; esac; return 1; }
case "$remote" in
*" clone "*)
	if fails exists; then echo "level=fatal msg=\\"instance \\\\\\"\${remote##* }\\\\\\" already exists\\"" >&2; exit 1; fi
	echo "\${remote##* }" > "$STUB_DIR/clone"
	if fails clone; then exit 1; fi ;;
*" start "*) touch "$STUB_DIR/running" ;;
*" stop "*)
	if fails stop; then exit 1; fi
	/bin/rm -f "$STUB_DIR/running" ;;
*" delete "*)
	if fails delete-once && [ ! -e "$STUB_DIR/asked" ]; then touch "$STUB_DIR/asked"; exit 255; fi
	/bin/rm -f "$STUB_DIR/clone" ;;
*" list "*)
	echo "yen-ref-base Stopped"
	if [ -e "$STUB_DIR/running" ]; then state=Running; else state=Stopped; fi
	if [ -e "$STUB_DIR/clone" ]; then echo "$(cat "$STUB_DIR/clone") $state"; fi ;;
*memory_pressure*)
	if fails measure && [ -e "$STUB_DIR/worked" ]; then exit 1; fi
	printf 'disk_free_gib=90\\npressure_level=1\\nmemory_free_percent=70\\n' ;;
*/bin/cat*) if fails pull; then exit 1; fi; echo pulled ;;
*"/bin/sh -s")
	script=$(cat)
	case "$script" in
	*console_user=self*) printf 'console_user=self\\ngui_session=yes\\nfinder=yes\\nlocked=no\\ncaffeinate=yes\\n' ;;
	*marker=identify*)
		if ! fails nouser; then echo user=someguest; fi
		if ! fails nohost; then echo host=someclone; fi
		echo marker=identify ;;
	*stub-hang*) touch "$STUB_DIR/hangs"; exec /bin/sleep 30 ;;
	*stub-refused*) echo "dev@build-host: Permission denied (publickey)." >&2; echo "home=/Users/dev/x"; exit 255 ;;
	*)
		touch "$STUB_DIR/worked"
		name=$(printf '%s\\n' "$script" | sed -n 's/^echo "marker=\\([^"]*\\)"$/\\1/p')
		if fails "hang-$name"; then touch "$STUB_DIR/hangs"; exec /bin/sleep 30; fi
		if [ -n "$name" ] && fails "$name"; then exit 1; fi
		echo "marker=$name" ;;
	esac ;;
esac
`;

/** Puts the stand-in in `dir`/bin; the environment makes a child process use it. */
export function stubSsh(dir: string, fail = ""): NodeJS.ProcessEnv {
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "ssh"), STUB_SSH);
	chmodSync(join(bin, "ssh"), 0o755);
	writeFileSync(join(dir, "log"), "");
	return {
		...process.env,
		PATH: `${bin}:${process.env.PATH}`,
		STUB_DIR: dir,
		STUB_FAIL: fail,
	};
}
