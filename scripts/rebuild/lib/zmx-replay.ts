// The zmx replay comparison (`_docs/16-rebuild.md` → zmx and linked engines):
// the synthetic byte streams, the comparison, and the PTY probe that starts a
// session, detaches, attaches again and keeps every byte the second client
// receives. The probe is Python because it needs `pty.fork`; it is written
// into scratch at run time and runs with `python3 -I`.

export interface Stream {
	name: string;
	/** Columns and rows of the first client, which starts the session. */
	first: string;
	/** Columns and rows of the second client, which receives the replay. */
	second: string;
	bytes: Uint8Array;
}

const enc = (s: string) => new TextEncoder().encode(s);
const lines = (n: number, width = 0) =>
	Array.from({ length: n }, (_, i) =>
		`row ${String(i + 1).padStart(3, "0")} ${"=".repeat(width)}`.trimEnd(),
	).join("\r\n");

/** The streams, each exercising one replay concern; the inputs are fixed bytes. */
export const STREAMS: Stream[] = [
	{
		name: "plain",
		first: "80x24",
		second: "80x24",
		bytes: enc("line one\r\nline two\r\n  indented line three\r\n"),
	},
	{
		name: "wrapped",
		first: "80x24",
		second: "80x24",
		bytes: enc(
			`${"W".repeat(100)}${"X".repeat(100)}\r\nafter the long line\r\n`,
		),
	},
	{
		name: "alternate",
		first: "80x24",
		second: "80x24",
		bytes: enc(
			"primary text\r\n\x1b[?1049h\x1b[2J\x1b[Halt screen line\r\n\x1b[5;10Hplaced",
		),
	},
	{
		name: "colors",
		first: "80x24",
		second: "80x24",
		bytes: enc(
			"\x1b[1mbold\x1b[0m \x1b[4munder\x1b[0m \x1b[31mred\x1b[0m \x1b[38;5;208mindexed\x1b[0m \x1b[38;2;10;20;30;48;2;200;100;50mtruecolor\x1b[0m\r\n",
		),
	},
	{
		name: "wide",
		first: "80x24",
		second: "80x24",
		bytes: enc("中文字符 テスト 한국어\r\n😀🚀 é ä\r\n"),
	},
	{
		name: "resize",
		first: "80x24",
		second: "50x20",
		bytes: enc(`${lines(30, 60)}\r\n`),
	},
	{
		name: "scrollback",
		first: "80x24",
		second: "80x24",
		bytes: enc(`${lines(60)}\r\n`),
	},
];

/**
 * The normalization applied before comparing: none. Both binaries write the
 * replay from the same terminal state, so the bytes must be equal; a session
 * name, a path or a time never enters these streams.
 */
export function normalize(bytes: Uint8Array): Uint8Array {
	return bytes;
}

export interface Comparison {
	equal: boolean;
	/** The first differing byte offset, or null when equal. */
	first_difference: number | null;
}

export function compareReplay(a: Uint8Array, b: Uint8Array): Comparison {
	const x = normalize(a);
	const y = normalize(b);
	const n = Math.min(x.length, y.length);
	for (let i = 0; i < n; i++)
		if (x[i] !== y[i]) return { equal: false, first_difference: i };
	if (x.length !== y.length) return { equal: false, first_difference: n };
	return { equal: true, first_difference: null };
}

/** A copy of `bytes` with one byte changed: the negative control's input. */
export function changeOneByte(bytes: Uint8Array, at: number): Uint8Array {
	const out = new Uint8Array(bytes);
	out[at] = (out[at] as number) ^ 0x01;
	return out;
}

/**
 * The PTY probe. Arguments: zmx, ZMX_DIR, stream file, first size, second
 * size, output file, pid file. Prints the pids it started and observed, and
 * `GONE|<pid>` for each that has exited after `zmx kill`.
 */
export const PROBE = String.raw`import fcntl, os, pty, select, signal, struct, subprocess, sys, termios, time
zmx, zdir, stream, size1, size2, out_path, pid_file = sys.argv[1:8]
env = {"ZMX_DIR": zdir, "HOME": zdir, "TMPDIR": zdir + "/", "PATH": "/usr/bin:/bin",
       "TERM": "xterm-256color", "LANG": "en_US.UTF-8", "ZMX_NO_DETACH_KEY": "1"}
def client(size, argv):
    cols, rows = (int(v) for v in size.split("x"))
    pid, fd = pty.fork()
    if pid == 0:
        os.chdir(zdir)
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", rows, cols, 0, 0))
        os.execve(zmx, argv, env)
    print(f"STARTED|client|{pid}", flush=True)
    out, start, last = b"", time.time(), time.time()
    while time.time() - start < 10.0:
        ready, _, _ = select.select([fd], [], [], 0.05)
        if ready:
            try:
                chunk = os.read(fd, 65536)
            except OSError:
                break
            if not chunk:
                break
            out, last = out + chunk, time.time()
        elif out and time.time() - last > 1.0:
            break
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    os.close(fd)
    return out
program = ["/bin/sh", "-c", 'echo $$ > "$1"; cat "$0"; exec sleep 120', stream, pid_file]
client(size1, [zmx, "attach", "s"] + program)
time.sleep(0.3)
replay = client(size2, [zmx, "attach", "s"])
listing = subprocess.run([zmx, "list"], env=env, capture_output=True, text=True).stdout
daemon = next((f[4:] for f in listing.replace("\t", " ").split() if f.startswith("pid=")), "")
shell = open(pid_file).read().strip()
print(f"OBSERVED|daemon|{daemon}")
print(f"OBSERVED|session-program|{shell}")
subprocess.run([zmx, "kill", "s"], env=env, capture_output=True)
for pid in [p for p in (daemon, shell) if p]:
    for _ in range(60):
        try:
            os.kill(int(pid), 0)
        except ProcessLookupError:
            print(f"GONE|{pid}")
            break
        time.sleep(0.05)
    else:
        os.kill(int(pid), signal.SIGTERM)
        print(f"TERMINATED|{pid}")
open(out_path, "wb").write(replay)
print(f"RAN|replay-probe|bytes={len(replay)}")
`;
