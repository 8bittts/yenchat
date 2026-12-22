"""Run a zsh script on a pty and answer its terminal queries from a plan.

usage: query-terminal.py <script> <plan>
The plan is JSON: {"<query hex>": [[<seconds to wait>, "<reply hex>"], ...]}.
Exits with the script's status.
"""

import json
import os
import pty
import sys
import time

script, plan_text = sys.argv[1:]
plan = {bytes.fromhex(q): replies for q, replies in json.loads(plan_text).items()}

pid, tty = pty.fork()
if pid == 0:
    os.execv("/bin/zsh", ["zsh", "-f", script])

seen = b""
while True:
    try:
        data = os.read(tty, 4096)
    except OSError:
        break
    if not data:
        break
    seen += data
    while True:
        found = [(seen.find(q), q) for q in plan if q in seen]
        if not found:
            break
        at, query = min(found)
        seen = seen[at + len(query) :]
        for wait, reply in plan[query]:
            time.sleep(wait)
            os.write(tty, bytes.fromhex(reply))

sys.exit(os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]))
