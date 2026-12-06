#!/bin/bash
# Run against the recorded PID of a signed YENVerify with a terminal open.
set -euo pipefail

pid=${1:-}
[[ $# == 1 && "$pid" =~ ^[1-9][0-9]*$ ]] || { echo "Usage: $0 <YENVerify PID>" >&2; exit 1; }
exe=$(/bin/ps -ww -p "$pid" -o comm=)
case "$exe" in
    */YENVerify.app/Contents/MacOS/yenverify) ;;
    *) echo "PID $pid is not the YENVerify executable." >&2; exit 1 ;;
esac
bash "$(dirname "$0")/../lib/verify-check-only-copy.sh" "${exe%/Contents/MacOS/yenverify}"

osascript - "$pid" <<'APPLESCRIPT'
on run argv
    set targetPID to item 1 of argv as integer
    tell application "System Events"
        tell (first application process whose unix id is targetPID and bundle identifier is "com.yenchat.yenverify")
            if (count windows) is 0 then error "Open a verification terminal first."
            set frontmost to true
            set terminalName to name of (value of attribute "AXFocusedWindow")
            set {tx, ty} to position of window terminalName
            repeat 2 times
                click (first menu item of menu 1 of menu bar item 2 of menu bar 1 whose name starts with "Check for Updates")
                repeat 120 times
                    if (count sheets of window terminalName) > 0 then error "An up-to-date check opened a sheet."
                    if exists (window "YEN is up to date") then exit repeat
                    delay 0.1
                end repeat
                if not (exists (window "YEN is up to date")) then error "Missing up-to-date notice. Verify that the build matches the feed."
                set {nx, ny} to position of window "YEN is up to date"
                if nx < tx or nx > tx + 40 or ny < ty or ny > ty + 100 then error "Notice is outside the terminal’s upper-left corner."
                if (name of (value of attribute "AXFocusedWindow")) is not terminalName then error "Notice took keyboard focus."
                repeat 60 times
                    if not (exists (window "YEN is up to date")) then exit repeat
                    delay 0.1
                end repeat
                if exists (window "YEN is up to date") then error "Notice did not dismiss itself."
            end repeat
            return "Two manual checks showed a temporary upper-left notice and kept the terminal focused."
        end tell
    end tell
end run
APPLESCRIPT
