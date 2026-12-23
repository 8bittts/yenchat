"""Run a command in a pseudo-terminal, press Return until it ends, and exit
with its status.

Usage: python3 -I attach-status.py <command...>

Exits 124 when the command still runs after 30 s.
"""
import os
import pty
import select
import signal
import sys
import time

pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[1], sys.argv[1:])
end = time.time() + 30
while True:
    ended, status = os.waitpid(pid, os.WNOHANG)
    if ended:
        sys.exit(os.waitstatus_to_exitcode(status))
    if time.time() > end:
        os.kill(pid, signal.SIGKILL)
        os.waitpid(pid, 0)
        sys.exit(124)
    try:
        if select.select([fd], [], [], 0.2)[0]:
            os.read(fd, 65536)
        else:
            os.write(fd, b"\r")
    except OSError:
        time.sleep(0.05)
