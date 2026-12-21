#!/bin/bash
# Run against a signed YENVerify, with or without a terminal.
# current (default): the copy matches the feed; the check shows the 2-second notice and keeps focus.
# found: the copy is older than the feed; the check opens Settings on General and no sheet.
set -euo pipefail

pid=${1:-}
mode=${2:-current}
[[ ($# == 1 || $# == 2) && "$pid" =~ ^[1-9][0-9]*$ && ("$mode" == current || "$mode" == found) ]] ||
    { echo "Usage: $0 <YENVerify PID> [current|found]" >&2; exit 1; }
exe=$(/bin/ps -ww -p "$pid" -o comm=)
case "$exe" in
    */YENVerify.app/Contents/MacOS/yenverify) ;;
    *) echo "PID $pid is not the YENVerify executable." >&2; exit 1 ;;
esac
bash "$(dirname "$0")/../lib/verify-check-only-copy.sh" "${exe%/Contents/MacOS/yenverify}"

osascript - "$pid" "$mode" <<'APPLESCRIPT'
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

on updatesSectionWindow(appProcess)
    tell application "System Events"
        repeat with candidate in (windows of appProcess as list)
            try
                repeat with elementRef in (entire contents of candidate as list)
                    if role of elementRef is "AXCheckBox" and name of elementRef is "Check for Updates Automatically" then return contents of candidate
                end repeat
            end try
        end repeat
    end tell
    return missing value
end updatesSectionWindow

on run argv
    set targetPID to item 1 of argv as integer
    set checkMode to item 2 of argv
    tell application "System Events"
        tell (first application process whose unix id is targetPID and bundle identifier is "com.yenchat.yenverify")
            set frontmost to true
            if checkMode is "found" then
                click (first menu item of menu 1 of menu bar item 2 of menu bar 1 whose name starts with "Check for Updates")
                set settingsWindow to missing value
                repeat 150 times
                    repeat with candidate in (windows as list)
                        if (count sheets of candidate) > 0 then error "A found update opened a sheet."
                    end repeat
                    set settingsWindow to my updatesSectionWindow(it)
                    if settingsWindow is not missing value then exit repeat
                    delay 0.1
                end repeat
                if settingsWindow is missing value then error "A found update did not open the Updates section in Settings."
                if exists (window "Software Update") then error "A found update opened the old update window."
                return "A found update opened Settings on General with the Updates section and no sheet."
            end if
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
                    if my updatesSectionWindow(it) is not missing value then error "An up-to-date check opened Settings."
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
