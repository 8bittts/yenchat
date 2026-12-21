#!/bin/bash
# Sparkle's update defaults in YEN's Info.plist: check once a day without a
# question, and download nothing before the user presses Download.
#
# verify_sparkle_update_keys <Info.plist>
#   Returns 0 when SUEnableAutomaticChecks is true, SUAllowsAutomaticUpdates is
#   false and SUAutomaticallyUpdate is absent. Otherwise prints the first
#   problem on stdout and returns 1, also when the plist or PlistBuddy is missing.

verify_sparkle_update_keys() {
    local plist="$1"
    local buddy=/usr/libexec/PlistBuddy
    local value

    [ -f "$plist" ] || { echo "Info.plist missing: $plist"; return 1; }
    [ -x "$buddy" ] || { echo "PlistBuddy missing: $buddy"; return 1; }

    value=$("$buddy" -c "Print :SUEnableAutomaticChecks" "$plist" 2>/dev/null) || value="missing"
    [ "$value" = "true" ] || { echo "SUEnableAutomaticChecks must be true (found: $value)"; return 1; }

    value=$("$buddy" -c "Print :SUAllowsAutomaticUpdates" "$plist" 2>/dev/null) || value="missing"
    [ "$value" = "false" ] || { echo "SUAllowsAutomaticUpdates must be false (found: $value)"; return 1; }

    if "$buddy" -c "Print :SUAutomaticallyUpdate" "$plist" >/dev/null 2>&1; then
        echo "SUAutomaticallyUpdate must be absent"
        return 1
    fi
    return 0
}
