# YEN TODOs

---
## MUST FOLLOW RULES and PROTOCOLS:

1. Never remove, delete, or modify this list unless directed to do so.
2. Active work only. Completed work lives in git history.
3. `_docs/todos.md` is the only backlog file.
4. Keep clear separation of concerns with phase-based checklists and zero task duplication.
5. Validate, review, and test each phase before moving to the next phase.
6. Stage and commit only files touched for the active phase. Ignore unrelated edits from other agents.
7. Write durable findings into the `_docs/` file that owns the topic, replacing any sentence they contradict; history and research go only in `00-foundation.md`.
8. End every phase with a docs-alignment step that updates internal and public documentation and runs the project's declared gates.
9. Fix correctness, accuracy, and routing gaps before design polish or cleanup work.
10. Update Claude project memory for reusable operational findings when novel implementation decisions are made; memory stays outside this public repository.
11. Keep review-only evidence out of persistent scratch docs; active follow-ups belong here and durable subsystem decisions belong in the owner doc.

---
## ACTIVE

Maintenance scope and approved exceptions are in [AGENTS.md](../AGENTS.md#maintenance-mode).
Routine releases and vendor updates run through `/update-yen`.

### Verify remote sessions on two Macs

Use YEN 1.294 or later on the attaching Mac and a disposable session on the peer.

- [ ] On a due Tailscale SSH check, open the approval page and look for a way to deny the request.
  If the page offers one, deny it and confirm the attach stops with exit 17.
  If it offers none, close this item with that finding, because the deadline path already stopped with exit 17 on a real tailnet.

Record the observed outcome in the commit that closes the item.

### Verify the Cursor connection with a real key

Owner doc: `_docs/13-desktop-features.md` → Optional menu and desktop features.

- [ ] Connect a real personal Cursor API key in a signed build and confirm the Cursor pools, the Grok Bot pool and Disconnect.
  Only mocked responses and a rejected key have run, and the operator holds the key.

---
## WATCH

- Check on occasion whether Ghostty has left GitHub (https://mitchellh.com/writing/ghostty-leaving-github); the `/update-yen` vendor phase breaks when it does, and `scripts/lib/upstream.sh` holds the forge plumbing.
