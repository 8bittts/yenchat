"""Run one interactive zsh in a pseudo-terminal and act on it, for the pane
fragment tests (tests/281-guest-pane-traps.test.ts).

Usage: python3 pane-pty.py <zdotdir> <folder> <actions json>

The shell starts in <folder> with ZDOTDIR=<zdotdir> and HOME=<folder>. Each
action is a list; a path is inside <folder>, and "{p}" stands for p/<shell pid>.
Only "ready", "lines", "prompt" and "exit" add a result:
  ["ready", path, n]       wait up to 20 s for the file to hold n lines
  ["usr1"] / ["usr2"]      signal the shell
  ["write", path, text]    write a file
  ["type", text]           type into the terminal
  ["sleep", seconds]
  ["lines", path]          record the file's lines
  ["prompt", text]         wait up to 10 s for a prompt after the output text
  ["exit"]                 wait up to 5 s for the shell to end; record its status
  ["burst", seconds, kind, done path, tail]
                           for <seconds>, a signal every 0.3-0.9 s: "winch" sends
                           SIGWINCH with a look (SIGUSR1) every 2 s, "usr1" sends
                           looks only, "cmd" sends SIGWINCH with an "info"
                           command every 3 s (cmd.txt beside the done path);
                           then waits <tail> s more (5 if absent). Records {"looks": [send epoch],
                           "cmds": [[seq, send epoch, epoch done.txt named it]]}.
The results go to stdout as JSON. The shell is ended by its PID at the end.
"""
import json
import os
import pty
import random
import select
import signal
import sys
import time

zdot, folder, actions = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])
pid, fd = pty.fork()
if pid == 0:
    os.chdir(folder)
    os.execve(
        "/bin/zsh",
        ["zsh", "-i"],
        {"ZDOTDIR": zdot, "HOME": folder, "TERM": "xterm", "PATH": "/usr/bin:/bin:/usr/sbin:/sbin"},
    )
out = b""
mark = 0
status = None


def pump(seconds):
    global out
    end = time.time() + seconds
    while True:
        left = end - time.time()
        if left <= 0:
            return
        r, _, _ = select.select([fd], [], [], min(left, 0.05))
        if r:
            try:
                out += os.read(fd, 65536)
            except OSError:
                time.sleep(min(left, 0.05))


def path(p):
    return os.path.join(folder, p.replace("{p}", os.path.join("p", str(pid))))


def lines(p):
    try:
        with open(path(p)) as f:
            return f.read().splitlines()
    except FileNotFoundError:
        return None


results = []
try:
    for a in actions:
        kind = a[0]
        if kind == "ready":
            has = lambda: len(lines(a[1]) or []) >= a[2]
            end = time.time() + 20
            while time.time() < end and not has():
                pump(0.05)
            results.append(has())
        elif kind == "usr1":
            os.kill(pid, signal.SIGUSR1)
        elif kind == "usr2":
            os.kill(pid, signal.SIGUSR2)
        elif kind == "write":
            with open(path(a[1]), "w") as f:
                f.write(a[2])
        elif kind == "type":
            mark = len(out)
            os.write(fd, a[1].encode())
        elif kind == "sleep":
            pump(a[1])
        elif kind == "lines":
            results.append(lines(a[1]))
        elif kind == "prompt":
            seen = lambda: (i := out.find(a[1].encode(), mark)) >= 0 and b"YENPANE> " in out[i:]
            end = time.time() + 10
            while time.time() < end and not seen():
                pump(0.01)
            results.append(seen())
        elif kind == "burst":
            seconds, how, done = a[1], a[2], a[3]
            looks, cmds, seen = [], [], {}
            cmd_file = os.path.join(os.path.dirname(path(done)), "cmd.txt")

            def watch(until):
                while time.time() < until:
                    pump(0.02)
                    last = lines(done) or []
                    if last and last[-1].split()[0] not in seen:
                        seen[last[-1].split()[0]] = time.time()

            t0 = time.time()
            next_look = next_cmd = t0 + 0.5
            while time.time() - t0 < seconds:
                now = time.time()
                if how == "usr1":
                    os.kill(pid, signal.SIGUSR1)
                    looks.append(time.time())
                else:
                    os.kill(pid, signal.SIGWINCH)
                if how == "winch" and now >= next_look:
                    os.kill(pid, signal.SIGUSR1)
                    looks.append(time.time())
                    next_look = now + 2
                if how == "cmd" and now >= next_cmd:
                    seq = str(len(cmds) + 1)
                    with open(cmd_file + ".new", "w") as f:
                        f.write(f"{seq} info\n")
                    os.replace(cmd_file + ".new", cmd_file)
                    os.kill(pid, signal.SIGUSR2)
                    cmds.append([seq, time.time()])
                    next_cmd = now + 3
                watch(time.time() + random.uniform(0.3, 0.9))
            watch(time.time() + (a[4] if len(a) > 4 else 5))
            results.append({"looks": looks, "cmds": [c + [seen.get(c[0])] for c in cmds]})
        elif kind == "exit":
            end = time.time() + 5
            while time.time() < end and status is None:
                got, st = os.waitpid(pid, os.WNOHANG)
                if got:
                    status = os.WEXITSTATUS(st) if os.WIFEXITED(st) else -1
                pump(0.05)
            results.append(status)
finally:
    if status is None:
        got, _ = os.waitpid(pid, os.WNOHANG)
        if not got:
            os.kill(pid, signal.SIGKILL)
            os.waitpid(pid, 0)
print(json.dumps(results))
