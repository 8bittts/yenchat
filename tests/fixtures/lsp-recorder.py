"""A language server that answers each request and appends it to $LSP_LOG."""

import json
import os
import sys
import time


def read():
    length = 0
    while True:
        line = sys.stdin.buffer.readline()
        if not line:
            return None
        if line in (b"\r\n", b"\n"):
            break
        key, value = line.decode("ascii").split(":", 1)
        if key.lower() == "content-length":
            length = int(value)
    return json.loads(sys.stdin.buffer.read(length))


def answer(message, result):
    body = json.dumps({"jsonrpc": "2.0", "id": message["id"], "result": result})
    data = body.encode()
    sys.stdout.buffer.write(b"Content-Length: %d\r\n\r\n" % len(data) + data)
    sys.stdout.buffer.flush()


def place(uri, line, start, end):
    edges = {
        "start": {"line": line, "character": start},
        "end": {"line": line, "character": end},
    }
    return {"uri": uri, "range": edges}


while True:
    message = read()
    if message is None:
        break
    method = message.get("method", "")
    params = message.get("params") or {}
    uri = (params.get("textDocument") or {}).get("uri", "")
    if method == "initialize":
        # LSP_INIT_DELAY: seconds to wait after initialize arrives, counted
        # from the server's own clock, so a slow start cannot shorten it.
        time.sleep(float(os.environ.get("LSP_INIT_DELAY", "0")))
        while os.path.exists(os.environ["LSP_LOG"] + ".hold"):
            time.sleep(0.05)
        answer(message, {"capabilities": {"codeActionProvider": True}})
        continue
    if "id" not in message:
        continue
    with open(os.environ["LSP_LOG"], "a", encoding="utf-8") as log:
        log.write(json.dumps({"method": method, "params": params}) + "\n")
    if method == "textDocument/hover":
        answer(message, {"contents": "a number"})
    elif method == "textDocument/definition":
        answer(message, place(uri, 0, 13, 16))
    elif method == "textDocument/references":
        used = [place(uri, 1, 12, 15)]
        if params["context"]["includeDeclaration"]:
            used.insert(0, place(uri, 0, 13, 16))
        answer(message, used)
    elif method == "textDocument/rename":
        edit = {**place(uri, 0, 13, 16), "newText": params["newName"]}
        answer(message, {"changes": {uri: [edit]}})
    else:
        answer(message, [])
