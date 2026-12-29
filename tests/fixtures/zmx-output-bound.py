"""Do zmx's output queues stay bounded when a reader stops, and lose nothing?

Usage: python3 -I zmx-output-bound.py <zmx-binary> <socket-dir> <case>

Each client is a 40x120 pty this script reads or leaves unread. Cases:
stopped      the only client stops for HOLD s under a flood, then reads every
             line once, in order.
two          a second client never reads; the leader still gets every line.
two-pause    as two, but the leader has taken nothing for a while when the
             second client attaches, and for PAUSE s after that.
leader-pause a short session: the leader takes nothing for PAUSE s while the
             second client gets the rest; then the leader gets every line too.
             The program writes each part once the second client has read the
             one before, so no lack of processor time makes that client lag.
             With SECOND=late the second client's process is stopped for
             LATE s first, as a Mac without processor time for it does.
lag          a short session that fits the scrollback: the second client reads
             LAG_LIVE lines, stops while the rest come, then reads again. It
             is redrawn, gets no line twice, and ends on the session's state.
leader-stop  the leader stops for HOLD s; the second client keeps getting
             output, and both end on the session's state with no line twice.
leader-full  the leader takes nothing until a flood far over the 4 MiB kept
             for it is done, then reads: it gets the kept lines in order, then
             the session's state, and the daemon gives the memory back.
leader-change the leader stops, and the second client types while the leader is
             behind; the first client still gets every line.
leaders-many LEADERS clients type in turn and then stop, each behind by more than
             4 MiB: the present leader and the one before it keep their lines,
             the older ones give way, the daemon stays bounded, and each ends
             on the session's state when it reads again.
record       the terminal's record is there while a session runs and goes with it,
             after its program ends and after a kill, also when the name is reused.
leader-gone  the leader never reads again: the program and the second client
             go on to the end.
three        the leader and the second client read slowly, a third never does:
             the leader gets every line, the second ends on the session's state.
kill         the only client stops, then `zmx kill`: the daemon is gone within
             KILL_LIMIT_S, and with PANE=closed (the pty closed first, as when
             YEN closes a pane) so is the client.
modes        the program enters the alternate screen with mouse reporting,
             bracketed paste and a hidden cursor, and leaves them while the
             second client is stopped; after its redraw the second client's
             screen, modes and cursor equal the session's.
modes-alt    as modes, but the program is still on the alternate screen at the
             redraw; after it leaves, the primary screen and cursor match too.
stall        the only client stops for longer than the stall limit: the program
             waits at first, then runs on, and the client is redrawn onto the
             session's state when it reads again.
end          the session ends while the second client is stopped; when it
             reads again it gets its redraw before the end.
Footprints (compressed pages included) of the stopped client and the daemon
must stay under LIMIT_MIB. The last line is PASS or FAIL with the reasons;
exit 2 means the probe could not run. Stops only what it started.
"""
from concurrent.futures import ThreadPoolExecutor
import fcntl
import os
import pty
import re
import select
import signal
import struct
import subprocess
import sys
import termios
import time

zmx, sock, case = sys.argv[1:4]
ROWS, COLS = 40, 120
LINES = 400_000
LAG_LIVE, LAG_LINES = 3_000, 9_500  # the whole lag session fits the 10,000-line scrollback
ALT_LINES = 150_000
HOLD = 6.0
LATE = 2.0
PART = 1_000  # lines the program writes at once in leader-pause: 0.1 MiB, under the 0.25 MiB at which a client is redrawn
PAUSE_LIMIT_S = 25.0  # a leader that wrongly held the program would do so for 30 s
PAUSE = 4.0  # longer than the 1 s after which a stopped leader no longer holds the program
KEPT_LINES = 38_000  # 4 MiB of these lines, less what the messages around them take
KEPT_MIB = 4
READ_LIMIT = 90.0
LIMIT_MIB = 32
# Limits that hold on a loaded Mac: a held leader lets about 2,500 lines
# through, and the daemon is gone 0.6 s after zmx kill (0.5 s is its own wait).
MIN_LINES_WHILE_STOPPED = 5_000
KILL_LIMIT_S = 3.0
STALL_LIMIT_S = 75.0  # zmx stops holding for a stalled lone leader after 30 s
env = {k: v for k, v in os.environ.items() if not k.startswith("ZMX_")}
env.update(ZMX_DIR=sock, ZMX_NO_DETACH_KEY="1", TERM="xterm-256color")
name = "bound-probe-" + str(os.getpid())
trigger = os.path.join(sock, "leave")
LINE = '"L$_ " . ("y" x 100) . "\\n"'
ENTER = "\\e[?1049h\\e[?1000h\\e[?1006h\\e[?2004h\\e[?25l\\e[H"
LEAVE = "\\e[?25h\\e[?2004l\\e[?1006l\\e[?1000l\\e[?1049l"
# Each program waits 1 s first: output written before a client attaches
# reaches it only as a snapshot, which is not what this measures.
WAIT = "select(undef, undef, undef, 1.0); "
FLOOD = WAIT + f"$| = 0; print {LINE} for 0..{LINES - 1}; $| = 1; "
SHORT = (
    WAIT + f"$| = 1; print {LINE} for 0..{LAG_LIVE - 1}; select(undef, undef, undef, 1.5); "
    f"$| = 0; print {LINE} for {LAG_LIVE}..{LAG_LINES - 1}; $| = 1; "
)
ALT = (
    WAIT + '$| = 0; print "P$_ primary\\n" for 0..49; '
    f'print "{ENTER}"; print "A$_ " . ("y" x 100) . "\\n" for 0..{ALT_LINES - 1}; '
    + (f'print "{LEAVE}"; print {LINE} for 0..29999; ' if case == "modes" else "")
    + 'print "END\\n"; $| = 1; '
    + (f'select(undef, undef, undef, 0.2) until -e "{trigger}"; print "{LEAVE}BACK\\n"; ' if case == "modes-alt" else "")
)
PARTS = WAIT + '$| = 1; print "READY\n"; ' + "".join(
    f'select(undef, undef, undef, 0.02) until -e "{sock}/part{first}"; $| = 0; '
    f"print {LINE} for {first}..{min(first + PART, LAG_LINES) - 1}; $| = 1; " for first in range(0, LAG_LINES, PART))
PROGRAM = {"lag": SHORT + "sleep 120;", "leader-pause": PARTS + "sleep 120;", "end": SHORT + "exit 0;", "modes": ALT + "sleep 120;", "modes-alt": ALT + "sleep 120;"}
SLOW_LINES = 25_000
LEADERS, BLOCK = 6, 60_000  # a block is 6 MiB
MANY_MIB = 14  # 8 MiB for all leaders together, 256 KiB for each client, and room to grow
KEYS = {"leader-change": (2, SLOW_LINES // 2), "leaders-many": (LEADERS, BLOCK)}
if case == "three":
    FLOOD = FLOOD.replace(f"0..{LINES - 1}", f"0..{SLOW_LINES - 1}")
if case in KEYS:
    # Each block after the first waits for a key, so the client that typed it leads.
    parts, size = KEYS[case]
    FLOOD = "system('stty raw -echo onlcr opost'); " + WAIT + "$| = 1; " + "".join(
        ("sysread(STDIN, $k, 1); " if n or case == "leaders-many" else "")
        + f"$| = 0; print {LINE} for {n * size}..{(n + 1) * size - 1}; $| = 1; " for n in range(parts))
TOTAL = KEYS[case][0] * KEYS[case][1] if case in KEYS else LAG_LINES if case in ("lag", "end", "leader-pause") else SLOW_LINES if case == "three" else LINES
LINE_RE = re.compile(rb"L(\d+) y")
fail = []
peak = {}
clients = []


class Client:
    def __init__(self, argv):
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack("HHHH", ROWS, COLS, 0, 0))
            os.execve(zmx, [zmx, "attach", name] + argv, env)
        os.set_blocking(self.fd, False)
        self.got = bytearray()
        self.open = True
        clients.append(self)

    def read(self):
        while self.open:
            try:
                b = os.read(self.fd, 65536)
            except BlockingIOError:
                return
            except OSError:
                b = b""
            if not b:
                self.open = False
                return
            self.got.extend(b)

    def has(self, needle, tail=8192):
        return needle in self.got[-tail:]

    def numbers(self):
        return [int(x) for x in LINE_RE.findall(bytes(self.got))]

    def repeated(self):
        """How many lines the terminal holds twice. A redraw starts with a CAN
        and clears the screen, so the lines on it are not held any more."""
        first, *redraws = bytes(self.got).split(b"\x18")
        held = LINE_RE.findall(first)
        for redraw in redraws:
            held[-ROWS:] = LINE_RE.findall(redraw)
        return len(held) - len(set(held))


def read_footprint(pid, start_before):
    with subprocess.Popen(["footprint", "-f", "bytes", "-p", str(pid)], stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, text=True) as proc:
        if start_before is not None and time.monotonic() >= start_before:
            proc.kill()
            return -1
        try:
            out, _ = proc.communicate(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()
            return -1
    m = re.search(r"Footprint: (\d+) B", out) if proc.returncode == 0 else None
    return int(m.group(1)) // 1048576 if m else -1


def ps_rows():
    out = subprocess.run(["ps", "-axo", "pid=,ppid=,stat=,command="], capture_output=True, text=True).stdout
    return [line.split(None, 3) for line in out.splitlines()]


def footprint_mib(pid, start_before=None):
    value = read_footprint(pid, start_before)
    if value <= 0:
        print("NO-FOOTPRINT for process", pid)
        sys.exit(2)
    return value


def find_daemon(retired=()):
    # The daemon forks from the first client and leads its own session (stat
    # has "s"); its parent is that client, or launchd once the client is gone.
    mine = {c.pid for c in clients}
    for _ in range(40):
        for p in ps_rows():
            if len(p) != 4 or name not in p[3] or "s" not in p[2] or p[2].startswith("Z"):
                continue
            if int(p[0]) in mine or int(p[0]) in retired:
                continue
            if p[1] == "1" or int(p[1]) in mine:
                return int(p[0])
        time.sleep(0.1)
    print("NO-DAEMON")
    sys.exit(2)


def paused_peak(pid, deadline):
    highest = 0
    while True:
        final = time.monotonic() >= deadline
        value = footprint_mib(pid, start_before=deadline if highest == 0 else None)
        highest = max(highest, value)
        if final:
            return highest
        time.sleep(max(0, min(1, deadline - time.monotonic())))


def pump(readers, secs, until=lambda: False, watch=None, nap=0.0):
    """Read the readers for up to secs or until until() holds, napping after
    each round; sample footprints each second."""
    def sample():
        for k, pid in (watch or {}).items():
            peak[k] = max(peak.get(k, 0), footprint_mib(pid))

    t = last = time.monotonic()
    while time.monotonic() - t < secs and not until():
        live = [c.fd for c in readers if c.open]
        if live:
            select.select(live, [], [], 0.1)
        else:
            time.sleep(0.1)
        for c in readers:
            c.read()
        time.sleep(nap)
        if time.monotonic() - last >= 1.0:
            sample()
            last = time.monotonic()
    sample()  # at least once, also when the readers finish within a second


def write_part(first):
    open(f"{sock}/part{first}", "w").close()


def write_parts(first, end, readers, limit):
    """Have the program write these lines, each part once the last of the
    readers has read the part before."""
    deadline = time.monotonic() + limit
    for part in range(first, end, PART):
        write_part(part)
        last = b"L%d y" % (min(part + PART, end) - 1)
        pump(readers, deadline - time.monotonic(), until=lambda: readers[-1].has(last))


def quiet(readers, secs=1.5):
    """Read until no reader gets a byte for secs."""
    t = time.time()
    while time.time() - t < 20.0:
        before = sum(len(c.got) for c in readers)
        pump(readers, secs)
        if sum(len(c.got) for c in readers) == before:
            return


TOKEN = re.compile(
    rb"(?P<text>[\x20-\x7e]+)|(?P<csi>\x1b\[(?P<p>[\x30-\x3f]*)[\x20-\x2f]*(?P<f>[\x40-\x7e]))"
    rb"|(?P<osc>\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))|(?P<esc>\x1b[\x20-\x2f]*[\x30-\x7e])|(?P<utf>[\x80-\xff]+)|(?P<c>[\x00-\x1f\x7f])",
)
WATCHED = {1: False, 7: True, 25: True, 1000: False, 1002: False, 1003: False, 1004: False, 1006: False, 2004: False}


def blank():
    return [[" "] * COLS for _ in range(ROWS)]


class Term:
    """Just enough of a terminal for these streams: text, cursor moves,
    erase, both screens (47, 1047, 1049) and the private modes in WATCHED."""

    def __init__(self, data):
        self.screens = {False: blank(), True: blank()}
        self.alt = False
        self.row = self.col = 0
        self.wrap = False
        self.saved = self.saved_1049 = (0, 0)
        self.modes = dict(WATCHED)
        for m in TOKEN.finditer(data):
            self.token(m)

    @property
    def screen(self):
        return self.screens[self.alt]

    def newline(self):
        if self.row < ROWS - 1:
            self.row += 1
            return
        del self.screen[0]
        self.screen.append([" "] * COLS)

    def text(self, chunk):
        while chunk:
            if self.wrap:
                self.col, self.wrap = 0, False
                self.newline()
            part, chunk = chunk[: COLS - self.col], chunk[COLS - self.col :]
            self.screen[self.row][self.col : self.col + len(part)] = list(part)
            self.col += len(part)
            if self.col == COLS:
                self.col, self.wrap = COLS - 1, True

    def private(self, n, on):
        if n not in (47, 1047, 1049):
            if n in self.modes:
                self.modes[n] = on
            return
        if on == self.alt:
            return
        if on and n == 1049:
            self.saved_1049 = (self.row, self.col)
        if (on and n == 1049) or (not on and n == 1047):
            self.screens[True] = blank()
        self.alt = on
        if not on and n == 1049:
            self.row, self.col = self.saved_1049

    def erase(self, f, n):
        s, r, c = self.screen, self.row, self.col
        if f == "K":
            span = {0: range(c, COLS), 1: range(c + 1)}.get(n, range(COLS))
            for i in span:
                s[r][i] = " "
        elif n == 2:
            self.screens[self.alt] = blank()
        else:
            rows = range(r + 1, ROWS) if n == 0 else range(r)
            for i in rows:
                s[i] = [" "] * COLS
            self.erase("K", n)

    def csi(self, p, f):
        if p.startswith("?"):
            if f in "hl":
                for x in p[1:].split(";"):
                    if x.isdigit():
                        self.private(int(x), f == "h")
            return
        if p.startswith((">", "<", "=")):
            return
        nums = [int(x) if x.isdigit() else 0 for x in p.split(";")] if p else []
        n = nums[0] if nums else 0
        self.wrap = False
        if f in "Hf":
            self.row, self.col = max(1, n) - 1, max(1, nums[1] if len(nums) > 1 else 1) - 1
        elif f in "ABCD":
            dr, dc = {"A": (-1, 0), "B": (1, 0), "C": (0, 1), "D": (0, -1)}[f]
            self.row += dr * max(1, n)
            self.col += dc * max(1, n)
        elif f == "G":
            self.col = max(1, n) - 1
        elif f == "d":
            self.row = max(1, n) - 1
        elif f in "JK":
            self.erase(f, n)
        self.row = min(max(self.row, 0), ROWS - 1)
        self.col = min(max(self.col, 0), COLS - 1)

    def token(self, m):
        kind = m.lastgroup
        if kind in ("text", "utf"):
            self.text(m.group("text").decode("latin-1") if kind == "text" else "?")
        elif kind in ("csi", "p", "f"):
            self.csi(m.group("p").decode(), m.group("f").decode())
        elif kind == "esc":
            e = m.group("esc")[1:]
            if e == b"7":
                self.saved = (self.row, self.col)
            elif e == b"8":
                self.row, self.col = self.saved
            elif e in (b"D", b"E"):
                self.col = 0 if e == b"E" else self.col
                self.newline()
            elif e == b"M" and self.row > 0:
                self.row -= 1
        elif kind == "c":
            c = m.group("c")
            if c in b"\r\n":
                self.wrap = False
            if c == b"\r":
                self.col = 0
            elif c == b"\n":
                self.newline()
            elif c == b"\b":
                self.col = max(0, self.col - 1)

    def state(self):
        rows = ["".join(r).rstrip() for r in self.screen]
        while rows and not rows[-1]:
            rows.pop()
        return {"alt": self.alt, "modes": self.modes, "cursor": (self.row, self.col), "screen": rows}


def session_state():
    out = subprocess.run([zmx, "history", "--vt", "--screen", name], env=env, capture_output=True, timeout=30)
    return Term(out.stdout).state()


def last_session_line():
    nums = [int(x) for x in LINE_RE.findall("\n".join(session_state()["screen"]).encode())]
    return nums[-1] if nums else -1


def same_state(label, c, want):
    have = Term(bytes(c.got)).state()
    for key in ("alt", "modes", "cursor", "screen"):
        if have[key] != want[key]:
            h, w = have[key], want[key]
            if key == "screen":
                n = next((i for i, (a, b) in enumerate(zip(h, w)) if a != b), min(len(h), len(w)))
                h, w = f"rows={len(h)} row {n}: {h[n : n + 1]}", f"rows={len(w)} {w[n : n + 1]}"
            fail.append(f"{label} {key} differs: {h} vs {w}")


def redrawn_once(label, c):
    if b"\x18" not in c.got:
        fail.append(f"{label} was never redrawn, so this run tested nothing")
    if c.repeated():
        fail.append(f"{label} got {c.repeated()} lines twice")


def complete(label, c):
    nums = c.numbers()
    if nums != list(range(TOTAL)):
        fail.append(f"{label} lines={len(nums)} of {TOTAL} in_order={nums == list(range(len(nums)))}")


def finish(readers):
    pump(readers, READ_LIMIT, until=lambda: any(c.has(b"L%d y" % (TOTAL - 1)) for c in readers))
    quiet(readers)
    want = session_state()
    if f"L{TOTAL - 1} y" not in "".join(want["screen"][-1:]):
        fail.append(f"session did not finish: screen ends {want['screen'][-1:]}")
    return want


def run():
    if case == "record":
        record = os.path.join(sock, name + ".tty")
        # A previous daemon can still be exiting after it unlinks the socket.
        retired = set()
        for end in ("exit", "kill", "exit"):
            c = Client(["/bin/sh", "-c", "read x"])
            pump([c], 20.0, until=lambda: os.path.exists(record) and os.path.getsize(record) > 0)
            daemon = find_daemon(retired)
            pump([c], 0.5, watch={"daemon": daemon})
            if not os.path.exists(record):
                fail.append(f"no record while the session runs ({end})")
            if end == "exit":
                os.write(c.fd, b"\r")
            else:
                subprocess.run([zmx, "kill", name], env=env, capture_output=True, timeout=30)
            pump([c], 20.0, until=lambda: not c.open and not os.path.exists(os.path.join(sock, name)))
            if os.path.exists(os.path.join(sock, name)):
                fail.append(f"the session did not end ({end})")
            if os.path.exists(record):
                fail.append(f"the record outlived its session ({end})")
            retired.add(daemon)
        return
    if case == "kill":
        c1 = Client(["/usr/bin/perl", "-e", FLOOD + "sleep 120;"])
        d = find_daemon()
        pump([], 2.0, watch={"client": c1.pid, "daemon": d})
        if os.environ.get("PANE") == "closed":
            os.close(c1.fd)
            c1.open = False
            c1.fd = None
        k0 = time.time()
        subprocess.run([zmx, "kill", name], env=env, capture_output=True, timeout=30)
        d_gone = c_gone = None
        while time.time() - k0 < 8.0 and (d_gone is None or c_gone is None):
            if d_gone is None and not any(p[0] == str(d) and not p[2].startswith("Z") for p in ps_rows()):
                d_gone = time.time() - k0
            if c_gone is None and os.waitpid(c1.pid, os.WNOHANG)[0]:
                c_gone = time.time() - k0
                clients.remove(c1)
            time.sleep(0.02)
        print(f"daemon_gone_s={d_gone} client_gone_s={c_gone} pane={os.environ.get('PANE', 'open')}")
        if d_gone is None or d_gone > KILL_LIMIT_S:
            fail.append(f"daemon took {d_gone} s after kill")
        if c1.fd is None and (c_gone is None or c_gone > KILL_LIMIT_S):
            fail.append(f"client took {c_gone} s after kill with its pane closed")
        return
    started = time.monotonic()
    c1 = Client(["/usr/bin/perl", "-e", PROGRAM.get(case, FLOOD + "sleep 120;")])
    if case in ("stopped", "stall"):
        d = find_daemon()
        watch = {"client": c1.pid, "daemon": d}
        if case == "stopped":
            pump([], HOLD, watch=watch)
            finish([c1])
            complete("client", c1)
            return
        # stall: the program waits while the client may still come back ...
        pump([], 5.0, watch=watch)
        early = last_session_line()
        early_time = time.monotonic() - started
        pump([], 15.0, watch=watch)
        later = last_session_line()
        later_time = time.monotonic() - started
        if early != later or later >= TOTAL - 1:
            fail.append(f"program did not wait for the stopped client: line {early} at {early_time:.2f} s, {later} at {later_time:.2f} s from launch")
        # ... and runs on once it has taken nothing for the stall limit.
        t = time.monotonic()
        while last_session_line() < TOTAL - 1 and time.monotonic() - t < STALL_LIMIT_S:
            pump([], 1.0, watch=watch)
        print(f"observed line {early} at {early_time:.2f} s and {later} at {later_time:.2f} s, "
              f"checked completion at {time.monotonic() - started:.2f} s from launch")
        if last_session_line() < TOTAL - 1:
            fail.append(f"program never ran on within {STALL_LIMIT_S:.0f} s of the second check")
        quiet([c1])
        redrawn_once("client", c1)
        same_state("client", c1, session_state())
        return
    # The first client becomes the leader.
    if case == "leader-pause":
        pump([c1], READ_LIMIT, until=lambda: c1.has(b"READY"))
    else:
        pump([c1], 0.5)
    if case == "two-pause":
        pump([c1], READ_LIMIT, until=lambda: b"L50000 y" in c1.got)
        pump([], 0.5)  # the leader is behind before the second client attaches
    c2 = Client([])
    d = find_daemon()
    if case.startswith("two"):
        watch = {"stalled": c2.pid, "daemon": d}
        if case == "two-pause":
            pump([], PAUSE, watch=watch)
        pump([c1], READ_LIMIT, until=lambda: c1.has(b"L%d y" % (TOTAL - 1)), watch=watch)
        complete("leader", c1)
        return
    if case == "leader-pause":
        pump([c1, c2], READ_LIMIT, until=lambda: c2.has(b"READY"))
        write_parts(0, LAG_LIVE, [c1, c2], READ_LIMIT)
        pump([c1], READ_LIMIT, until=lambda: c1.has(b"L%d y" % (LAG_LIVE - 1)))
        # Waiting for footprint on the reader can make the second client fall behind and redraw.
        with ThreadPoolExecutor(max_workers=2) as monitor:
            paused = time.monotonic()
            client = monitor.submit(paused_peak, c1.pid, paused + PAUSE)
            daemon = monitor.submit(paused_peak, d, paused + PAUSE)
            if os.environ.get("SECOND") == "late":
                os.kill(c2.pid, signal.SIGSTOP)
                write_part(LAG_LIVE)
                time.sleep(LATE)
                os.kill(c2.pid, signal.SIGCONT)
            write_parts(LAG_LIVE, TOTAL, [c2], PAUSE_LIMIT_S)
            if c2.numbers()[-1:] != [TOTAL - 1]:
                fail.append(f"second client was at line {c2.numbers()[-1:]} after the leader's pause")
            pump([c2], paused + PAUSE - time.monotonic())
            peak["client"] = client.result()
            peak["daemon"] = daemon.result()
        pump([c2], 0, watch={"client": c1.pid, "daemon": d})  # the leader's lines now all wait
        want = finish([c1, c2])
        for label, c in (("leader", c1), ("second client", c2)):
            complete(label, c)
            if b"\x18" in c.got:
                fail.append(f"{label} redrew while the second client was reading")
            same_state(label, c, want)
        return
    if case == "leader-change":
        half = b"L%d y" % (TOTAL // 2 - 1)
        pump([c2], READ_LIMIT, until=lambda: c2.has(half), watch={"client": c1.pid, "daemon": d})
        os.write(c2.fd, b"k")
        pump([c2], READ_LIMIT, until=lambda: c2.has(b"L%d y" % (TOTAL - 1)))
        want = finish([c1, c2])
        complete("first client", c1)
        for label, c in (("first client", c1), ("second client", c2)):
            same_state(label, c, want)
        return
    if case == "leaders-many":
        group = [c1, c2] + [Client([]) for _ in range(LEADERS - 1)]
        pump(group, 1.5)
        for n in range(LEADERS):
            os.write(group[n].fd, b"k")
            pump(group[n + 1 :], READ_LIMIT, until=lambda: group[-1].has(b"L%d y" % ((n + 1) * BLOCK - 1)), watch={"daemon": d})
            quiet(group[n + 1 :], 0.5)
        full = footprint_mib(d)
        want = finish(group)
        after = footprint_mib(d)
        kept = []  # of the block that each one asked for, the lines before the first gap
        for n, c in enumerate(group[:LEADERS]):
            mine = [x for x in c.numbers() if x >= n * BLOCK]
            kept.append(next((i for i, x in enumerate(mine) if x != n * BLOCK + i), len(mine)))
        print(f"kept_lines={kept} daemon_mib_full={full} after={after}")
        for n, lines in enumerate(kept):
            if n >= LEADERS - 2 and lines < KEPT_LINES:
                fail.append(f"leader {n + 1} of {LEADERS} kept only {lines} lines")
            if n < LEADERS - 2 and lines >= KEPT_LINES:
                fail.append(f"leader {n + 1} of {LEADERS} did not give way")
        # What stays after the queues are empty is the session's own scrollback.
        if full - after > MANY_MIB:
            fail.append(f"the daemon held {full - after} MiB for {LEADERS} clients that led")
        for n, c in enumerate(group):
            if c.repeated():
                fail.append(f"client {n} got {c.repeated()} lines twice")
            same_state(f"client {n}", c, want)
        return
    if case == "three":
        c3 = Client([])
        pump([c1, c2, c3], 0.3)
        pump([c1, c2], READ_LIMIT, until=lambda: c1.has(b"L%d y" % (TOTAL - 1)),
             watch={"stalled": c3.pid, "daemon": d}, nap=0.01)
        want = finish([c1, c2])
        complete("leader", c1)
        if c2.repeated():
            fail.append(f"second client got {c2.repeated()} lines twice")
        for label, c in (("leader", c1), ("second client", c2)):
            same_state(label, c, want)
        return
    if case in ("leader-full", "leader-gone"):
        pump([c2], READ_LIMIT, until=lambda: c2.has(b"L%d y" % (TOTAL - 1)), watch={"client": c1.pid, "daemon": d})
        quiet([c2])
        want = session_state()
        same_state("second client", c2, want)
        if c2.numbers()[-1] != TOTAL - 1:
            fail.append(f"second client ended at line {c2.numbers()[-1]}")
        if case == "leader-gone":
            return
        full = footprint_mib(d)
        finish([c1, c2])
        after = footprint_mib(d)
        redrawn_once("leader", c1)
        same_state("leader", c1, want)
        nums = c1.numbers()
        kept = next((i for i, n in enumerate(nums) if n != i), len(nums))
        print(f"leader_kept_lines={kept} daemon_mib_full={full} after={after}")
        if kept < KEPT_LINES:
            fail.append(f"leader has only the first {kept} lines without a gap")
        if full - after < KEPT_MIB - 1:
            fail.append(f"daemon held {full} MiB with the kept output and {after} MiB after it was read")
        return
    if case == "leader-stop":
        pump([c2], 1.0, watch={"client": c1.pid, "daemon": d})
        mark = len(c2.numbers())
        pump([c2], HOLD - 1.0, watch={"client": c1.pid, "daemon": d})
        moved = len(c2.numbers()) - mark
        print(f"second_client_lines_while_leader_stopped={moved}")
        if moved < MIN_LINES_WHILE_STOPPED:
            fail.append(f"second client got only {moved} lines while the leader was stopped")
        want = finish([c1, c2])
        for label, c in (("leader", c1), ("second client", c2)):
            if c.repeated():
                fail.append(f"{label} got {c.repeated()} lines twice")
            same_state(label, c, want)
        return
    # lag, end, modes, modes-alt: the second client stops once it has seen
    # the live part (lag, end) or the program enter the alternate screen.
    seen = b"\x1b[?1049h" if case.startswith("modes") else b"L%d y" % (LAG_LIVE - 1)
    pump([c1, c2], READ_LIMIT, until=lambda: seen in c2.got)
    if seen not in c2.got:
        fail.append("second client missed its marker before the stall")
        return
    if case.startswith("modes"):
        before = Term(bytes(c2.got)).state()
        if not before["alt"] or before["modes"][1000] is not True or before["modes"][25] is not False:
            fail.append(f"second client never saw the program enter the alternate screen: {before}")
            return
    # end: the daemon waits 5 s for a stopped reader, so the second client reads
    # again once the leader has the last line, however long a loaded Mac takes.
    last = b"L%d y" % (TOTAL - 1)
    hold, over = (READ_LIMIT, lambda: c1.has(last)) if case == "end" else (HOLD, lambda: False)
    pump([c1], hold, until=over, watch={"stalled": c2.pid, "daemon": d})
    if case == "end":
        if not over():
            fail.append("leader missed its last line before the second client resumed")
            return
        pump([c1, c2], READ_LIMIT, until=lambda: not c1.open and not c2.open)
        complete("leader", c1)
        redrawn_once("second client", c2)
        same_state("second client", c2, Term(bytes(c1.got)).state())
        return
    # The second client lags only once the output has passed it, and a loaded
    # Mac can need longer than HOLD for that.
    mark = last if case == "lag" else b"END"
    pump([c1], READ_LIMIT, until=lambda: c1.has(mark, 4096))
    if not c1.has(mark, 4096):
        fail.append("leader missed its marker before the second client resumed")
        return
    if case == "lag":
        want = finish([c1, c2])
        complete("leader", c1)
        redrawn_once("lagging client", c2)
        same_state("lagging client", c2, want)
        return
    pump([c1, c2], READ_LIMIT, until=lambda: c1.has(b"END", 4096))
    quiet([c1, c2])
    redrawn_once("second client", c2)
    want = session_state()
    same_state("leader", c1, want)
    same_state("second client", c2, want)
    if case == "modes-alt":
        open(trigger, "w").close()
        pump([c1, c2], 20.0, until=lambda: c1.has(b"BACK", 4096) and c2.has(b"BACK", 4096))
        quiet([c1, c2], 1.0)
        want = session_state()
        same_state("leader after leaving", c1, want)
        same_state("second client after leaving", c2, want)


try:
    run()
finally:
    subprocess.run([zmx, "kill", name], env=env, capture_output=True, timeout=30)
    # Close the ptys first: a client exiting with unread pty output waits for
    # it to drain, so waiting on it with the pty still open never returns.
    for c in clients:
        if c.fd is not None:
            os.close(c.fd)
    for c in clients:
        try:
            os.kill(c.pid, signal.SIGKILL)
            os.waitpid(c.pid, 0)
        except (ProcessLookupError, ChildProcessError):
            pass

if not peak or min(peak.values()) <= 0:
    print(f"NO-FOOTPRINT peaks_mib={peak}", *fail)
    sys.exit(2)
if not all(v < LIMIT_MIB for v in peak.values()):
    fail.append(f"footprint over {LIMIT_MIB} MiB")
print(f"case={case} peaks_mib={peak} limit_mib={LIMIT_MIB}")
print("PASS" if not fail else "FAIL: " + "; ".join(fail))
