"""Does a zmx attach snapshot send a soft-wrapped line as one run of text?

Usage: python3 -I zmx-snapshot-wrap.py <zmx-binary> <socket-dir>

A 48-column client prints a 100-character line, detaches, and a second
48-column client attaches. Prints UNWRAPPED when the snapshot carries the line
without a hard break, so the pane can re-wrap and later reflow it; HARD-WRAPPED
otherwise. Exits non-zero when the probe itself cannot run.
"""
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

zmx, sock = sys.argv[1], sys.argv[2]
# The caller gives a home and an environment without a pane's ZMX_* variables:
# under an inherited ZMX_SESSION this attach is a nested one and zmx refuses it.
env = dict(os.environ, ZMX_DIR=sock, ZMX_NO_DETACH_KEY="1")
name = "wrap-probe-" + str(os.getpid())
marker = "R" * 50 + "S" * 50
# In two parts, so that the shell's echo of the command does not hold it.
END, END_COMMAND = b"printed-all", b"printf 'printed-%s\\n' all"


def attach(send=b""):
    """What a new client gets until the end mark shows, or for 20 seconds."""
    pid, fd = pty.fork()
    if pid == 0:
        os.execve(zmx, [zmx, "attach", name, "/bin/zsh", "-f"], env)
    fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", 30, 48, 0, 0))
    os.kill(pid, signal.SIGWINCH)
    out, end = b"", time.time() + 20
    while time.time() < end and END not in out:
        if select.select([fd], [], [], 0.1)[0]:
            try:
                out += os.read(fd, 65536)
            except OSError:
                break
        # The first bytes come once the session and its shell run at this size.
        if send and out:
            os.write(fd, send)
            send = b""
    os.close(fd)
    os.kill(pid, signal.SIGKILL)
    os.waitpid(pid, 0)
    return out


try:
    attach(f"printf '%s\\n' {marker}; ".encode() + END_COMMAND + b"\r")
    snapshot = attach()
finally:
    subprocess.run([zmx, "kill", name], env=env, capture_output=True)

text = re.sub(rb"\x1b\[[0-9;?]*[A-Za-z]|\x1b\][^\x07]*\x07", b"", snapshot).decode("latin1")
if END.decode() not in text:
    print("NO-SNAPSHOT")
    sys.exit(2)
print("UNWRAPPED" if marker in text else "HARD-WRAPPED")
