"""Run a program in a zmx session attached from a pseudo-terminal, end only the
client or leave it attached, run a command, and print as JSON whether the
program outlived it.

Usage: python3 zmx-client-end.py <zmx> <socket directory> <session> <ends|stays> <command...>

"ends" sends the client SIGTERM, as a stray kill or a crash would end it, and
the program is watched for 3 s after the command. With "stays" the command
closes the pane, so the program has 20 s to end on a loaded Mac. The command
gets one more argument, whether the client has exited ("true" or "false"). The
session is ended before this script returns.
"""
import json
import os
import pty
import re
import select
import signal
import subprocess
import sys
import threading
import time

zmx, directory, session, client = sys.argv[1:5]
command = sys.argv[5:]
env = dict(os.environ, ZMX_DIR=directory, ZMX_DIR_MODE="0700", ZMX_NO_DETACH_KEY="1")

pid, fd = pty.fork()
if pid == 0:
    program = "echo PROGRAM:$$:; exec sleep 600"
    os.execve(zmx, [zmx, "attach", session, "/bin/sh", "-c", program], env)


def read(seconds):
    """The next bytes; None when the client's terminal closed."""
    if not select.select([fd], [], [], seconds)[0]:
        return b""
    try:
        return os.read(fd, 65536) or None
    except OSError:
        return None


def drain():
    while read(1) is not None:
        pass


def alive(process):
    try:
        os.kill(process, 0)
        return True
    except ProcessLookupError:
        return False


out = b""
end = time.time() + 20
while time.time() < end and not re.search(rb"PROGRAM:\d+:", out):
    out += read(0.1) or b""
program = int(re.search(rb"PROGRAM:(\d+):", out)[1])

try:
    exited = False
    if client == "ends":
        os.kill(pid, signal.SIGTERM)
        drain()
        os.waitpid(pid, 0)
        exited = True
    else:
        threading.Thread(target=drain, daemon=True).start()
    before = alive(program)
    ran = subprocess.run([*command, str(exited).lower()], env=env, timeout=30)
    end = time.time() + (3 if exited else 20)
    while time.time() < end and alive(program):
        time.sleep(0.1)
    print(
        json.dumps(
            {"command": ran.returncode, "before": before, "after": alive(program)}
        )
    )
finally:
    subprocess.run([zmx, "kill", session], env=env, capture_output=True, timeout=10)
    if alive(program):
        os.kill(program, signal.SIGKILL)
