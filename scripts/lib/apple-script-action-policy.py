#!/usr/bin/env python3
"""
Align AppDelegate+AppleScript perform-action handling with YEN's shared
automation command policy.
"""

import sys


LEGACY_BLOCK = """        guard let terminal = command.evaluatedArguments?["on"] as? ScriptTerminal else {
            command.scriptErrorNumber = errAEParamMissed
            command.scriptErrorString = "Missing terminal target."
            return nil
        }

        return NSNumber(value: terminal.perform(action: action))
"""


ALLOWLIST_BLOCK = """        guard let terminal = command.evaluatedArguments?["on"] as? ScriptTerminal else {
            command.scriptErrorNumber = errAEParamMissed
            command.scriptErrorString = "Missing terminal target."
            return nil
        }

        guard isAppleScriptActionAllowed(action) else {
            logAutomationAudit(
                source: .appleScript,
                decision: "deny-action",
                detail: action
            )
            command.scriptErrorNumber = errAEEventFailed
            command.scriptErrorString = "This AppleScript action is not allowlisted in YEN."
            return nil
        }

        let performed = terminal.perform(action: action)
        if !performed {
            logAutomationAudit(
                source: .appleScript,
                decision: "perform-failed",
                detail: action
            )
        }

        return NSNumber(value: performed)
"""


CURRENT_BLOCK = """        guard let terminal = command.evaluatedArguments?["on"] as? ScriptTerminal else {
            command.scriptErrorNumber = errAEParamMissed
            command.scriptErrorString = "Missing terminal target."
            return nil
        }

        guard let resolvedCommand = resolveAutomationCommand(action) else {
            logAutomationAudit(
                source: .appleScript,
                decision: "deny-action",
                detail: action
            )
            command.scriptErrorNumber = errAEEventFailed
            command.scriptErrorString = "This AppleScript action is not allowlisted in YEN."
            return nil
        }

        let performed = terminal.perform(action: resolvedCommand.action)
        if !performed {
            logAutomationAudit(
                source: .appleScript,
                decision: "perform-failed",
                detail: resolvedCommand.action
            )
        }

        return NSNumber(value: performed)
"""


NEW_BLOCK = """        guard let terminal = command.evaluatedArguments?["on"] as? ScriptTerminal else {
            command.scriptErrorNumber = errAEParamMissed
            command.scriptErrorString = "Missing terminal target."
            return nil
        }

        guard isAppleScriptActionAllowed(action),
              let resolvedCommand = resolveAutomationCommand(action) else {
            logAutomationAudit(
                source: .appleScript,
                decision: "deny-action",
                detail: action
            )
            command.scriptErrorNumber = errAEEventFailed
            command.scriptErrorString = "This AppleScript action is not allowlisted in YEN."
            return nil
        }

        let performed = terminal.perform(action: resolvedCommand.action)
        if !performed {
            logAutomationAudit(
                source: .appleScript,
                decision: "perform-failed",
                detail: resolvedCommand.action
            )
        }

        return NSNumber(value: performed)
"""

# Dock Quit, log out, and restart send this event, and so does a scripted quit.
# The dictionary cannot tell them apart, so refusing the event refuses the system quit.
QUIT_OLD = """    /// Handler for the `quit` AppleScript command.
    ///
    /// Required selector name from the command in `sdef`:
    /// `handleQuitScriptCommand:`.
    @objc(handleQuitScriptCommand:)
    func handleQuitScriptCommand(_ command: NSScriptCommand) {
        guard validateScript(command: command) else { return }
        terminate(nil)
    }
"""

QUIT_NEW = """    /// Handler for the `quit` AppleScript command.
    ///
    /// Required selector name from the command in `sdef`:
    /// `handleQuitScriptCommand:`.
    ///
    /// Dock Quit, log out, and restart send this event, and so does a scripted quit.
    /// The two cannot be told apart, so the event always quits.
    @objc(handleQuitScriptCommand:)
    func handleQuitScriptCommand(_: NSScriptCommand) {
        terminate(nil)
    }
"""


def align_perform(content):
    if NEW_BLOCK in content:
        return content, "skip"
    for candidate in (CURRENT_BLOCK, ALLOWLIST_BLOCK, LEGACY_BLOCK):
        if candidate in content:
            return content.replace(candidate, NEW_BLOCK, 1), "applied"
    return content, "missing"


def align_quit(content):
    if QUIT_NEW in content:
        return content, "skip"
    if QUIT_OLD in content:
        return content.replace(QUIT_OLD, QUIT_NEW, 1), "applied"
    return content, "missing"


def main():
    if len(sys.argv) != 2:
        print("usage: apple-script-action-policy.py <AppDelegate+AppleScript.swift>", file=sys.stderr)
        return 2

    path = sys.argv[1]
    with open(path, "r", encoding="utf-8", errors="surrogateescape") as handle:
        content = handle.read()

    content, perform = align_perform(content)
    if perform == "missing":
        print("  ERROR: AppleScript perform action anchor not found in AppDelegate+AppleScript.swift")
        return 1

    content, quit = align_quit(content)
    if quit == "missing" and "handleQuitScriptCommand" in content:
        print("  ERROR: AppleScript quit anchor not found in AppDelegate+AppleScript.swift")
        return 1

    if perform == "skip" and quit in ("skip", "missing"):
        print("    AppleScript perform action policy already aligned (idempotent skip)")
        return 0

    with open(path, "w", encoding="utf-8", errors="surrogateescape") as handle:
        handle.write(content)
    if perform == "applied":
        print("    Aligned AppleScript perform action with shared automation policy")
    if quit == "applied":
        print("    Quit event always terminates")
    return 0


if __name__ == "__main__":
    sys.exit(main())
