"""Attach a raw program to a new zmx session in a pseudo-terminal, press
Ctrl+\\ (byte 0x1c), and print what happened as JSON.

Usage: python3 zmx-control-backslash.py <zmx> <socket directory> <session>

The environment is the caller's. "received" is whether the program read the
byte, and "ended" is whether the zmx client ended. The session stays; the
caller ends it.
"""
import json
import os
import pty
import select
import signal
import sys
import time

zmx, directory, session = sys.argv[1:4]
PROGRAM = (
    "import os,tty\n"
    "tty.setraw(0)\n"
    "os.write(1,b'READY')\n"
    "while True: os.write(1,b'GOT:'+os.read(0,64).hex().encode()+b';')\n"
)
pid, fd = pty.fork()
if pid == 0:
    env = dict(os.environ, ZMX_DIR=directory, ZMX_DIR_MODE="0700")
    os.execve(zmx, [zmx, "attach", session, "/usr/bin/python3", "-c", PROGRAM], env)


def wait_for(text, seconds):
    """Whether text arrived, and whether the client's terminal closed."""
    out = b""
    end = time.time() + seconds
    while time.time() < end and text not in out:
        if select.select([fd], [], [], 0.1)[0]:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b""
            if not data:
                return text in out, True
            out += data
    return text in out, False


result = {"ready": wait_for(b"READY", 20)[0]}
os.write(fd, b"\x1c")
result["received"], result["ended"] = wait_for(b"GOT:1c;", 10)
if not result["ended"]:
    os.kill(pid, signal.SIGKILL)
os.waitpid(pid, 0)
print(json.dumps(result))
