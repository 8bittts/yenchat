#!/bin/bash
# Run against a signed YENVerify matching the feed, with or without a terminal.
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
on noticeIn(targetWindow)
    tell application "System Events"
        repeat with elementRef in (entire contents of targetWindow as list)
            try
                if role of elementRef is "AXStaticText" and value of elementRef is "YEN is up to date" then return contents of elementRef
            end try
        end repeat
    end tell
    return missing value
end noticeIn

on run argv
    set targetPID to item 1 of argv as integer
    tell application "System Events"
        tell (first application process whose unix id is targetPID and bundle identifier is "com.yenchat.yenverify")
            set frontmost to true
            if (count windows) is 0 then
                click (first menu item of menu 1 of menu bar item 2 of menu bar 1 whose name starts with "Check for Updates")
                repeat 120 times
                    if exists menu bar item "YEN is up to date" of menu bar 1 then exit repeat
                    delay 0.1
                end repeat
                if not (exists menu bar item "YEN is up to date" of menu bar 1) then error "Missing windowless menu bar notice."
                repeat 60 times
                    if not (exists menu bar item "YEN is up to date" of menu bar 1) then exit repeat
                    delay 0.1
                end repeat
                if exists menu bar item "YEN is up to date" of menu bar 1 then error "Menu bar notice did not dismiss itself."
                return "Windowless check showed and dismissed the menu bar notice."
            end if
            set terminalName to name of (value of attribute "AXFocusedWindow")
            set zoomButton to first button of window terminalName whose subrole is "AXFullScreenButton" or subrole is "AXZoomButton"
            set {zx, zy} to position of zoomButton
            set {zw, zh} to size of zoomButton
            repeat 2 times
                click (first menu item of menu 1 of menu bar item 2 of menu bar 1 whose name starts with "Check for Updates")
                repeat 120 times
                    if (count sheets of window terminalName) > 0 then error "An up-to-date check opened a sheet."
                    if exists (window "YEN is up to date") then error "The notice opened over the terminal in a separate window."
                    set noticeText to my noticeIn(window terminalName)
                    if noticeText is not missing value then exit repeat
                    delay 0.1
                end repeat
                if noticeText is missing value then error "Missing title bar notice. Verify that the build matches the feed."
                set {nx, ny} to position of noticeText
                set {nw, nh} to size of noticeText
                if nx < zx + zw or nx > zx + zw + 70 or ny > zy + zh / 2 or ny + nh < zy + zh / 2 then error "Notice is outside the row of window buttons."
                if (name of (value of attribute "AXFocusedWindow")) is not terminalName then error "Notice took keyboard focus."
                repeat 60 times
                    if my noticeIn(window terminalName) is missing value then exit repeat
                    delay 0.1
                end repeat
                if my noticeIn(window terminalName) is not missing value then error "Notice did not dismiss itself."
            end repeat
            return "Two manual checks showed a temporary title bar notice and kept the terminal focused."
        end tell
    end tell
end run
APPLESCRIPT
