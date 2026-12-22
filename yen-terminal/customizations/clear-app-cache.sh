#!/bin/bash
# Clear YEN's data on this Mac
#
# For a first-launch test, or when YEN keeps a bad state. It quits YEN and
# removes the preferences, data and caches of the bundle identifier
# com.yenchat.yen. Your Scratchpad text, installed sound packs and wallpaper
# files are part of that data, and only config.yen and its background images
# come back.
#
# What it does:
#   1. Quits every process named exactly `yen`, YEN test copies included
#   2. Removes the quarantine flag of the installed YEN.app
#   3. Refreshes the Launch Services entry of the installed YEN.app, and
#      removes the entries of YEN.app copies in Xcode's DerivedData
#   4. Removes the saved window state
#   5. Removes the preferences
#   6. Removes the Application Support folder, and ~/.config/yen when empty
#   7. Removes the cache folder, which holds the update cache
#   8. Removes the sandbox container
#   9. Removes the HTTP storage
#   10. Removes the WebKit data
#   11. Removes the crash and diagnostic reports of YEN and its helpers
#   12. Refreshes the dates of the installed YEN.app and its shell integration
#
# What stays: the data of other bundle identifiers (YEN test copies and
# Ghostty too), ~/.config/yen when it holds files, ~/.local/state/yen
# (sessions and usage totals), ~/.cache/yen, and this checkout's host build.
#
# config.yen and the backgrounds/ directory it references are copied to
# ~/Library/Application Support/yen-config-backups/<timestamp>/ before the wipe and
# restored afterwards, so the clear does not cost the user their settings.
# Pass --fresh to skip the restore and get a true first-launch state.
# The newest 10 backups are kept; older ones are pruned.
#
# Usage:
#   ./customizations/clear-app-cache.sh           # wipe, then restore config.yen
#   ./customizations/clear-app-cache.sh --fresh   # wipe, keep the backup, restore nothing
#
# Exit codes:
#   0 = Success
#   1 = Error

# Don't use set -e - we handle errors explicitly with || true
# This allows the script to continue even if some cleanup steps fail

# ============================================================================
# PATH RESOLUTION
# ============================================================================

# Get absolute path to script directory (works from any calling directory)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# REPO_DIR is yen-terminal/ directory (one level up from customizations/)
REPO_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"

# Verify we're in the right place
if [ ! -d "$REPO_DIR/customizations" ]; then
    echo "ERROR: Script must be in yen-terminal/customizations/ directory"
    echo "  Script location: $SCRIPT_DIR"
    echo "  Expected parent: yen-terminal/"
    exit 1
fi

source "$REPO_DIR/../scripts/lib/yen-cli-resolve.sh"

# ============================================================================
# ARGUMENTS
# ============================================================================

RESTORE_CONFIG=1
for arg in "$@"; do
    case "$arg" in
        --fresh)
            RESTORE_CONFIG=0
            ;;
        -h|--help)
            echo "Usage: clear-app-cache.sh [--fresh]"
            echo "  --fresh  Do not restore config.yen after the wipe (true first-launch state)."
            echo "           A backup is still written to ~/Library/Application Support/yen-config-backups/."
            exit 0
            ;;
        *)
            echo "ERROR: Unknown argument: $arg"
            echo "Usage: clear-app-cache.sh [--fresh]"
            exit 1
            ;;
    esac
done

# ============================================================================
# HEADER
# ============================================================================

echo ""
echo "---------------"
echo "Clear YEN's data on this Mac"
echo "---------------"
echo ""

bundle="com.yenchat.yen"

LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
REPO_ROOT="$(cd "$REPO_DIR/.." && pwd)"
source "$REPO_ROOT/scripts/lib/host-app.sh"
LOCAL_BUILD_APP="$YEN_HOST_APP"
LOCAL_BUILD_CLI="$LOCAL_BUILD_APP/Contents/Resources/bin/yen"

INSTALLED_APP_PATHS=()
if [ -d "/Applications/YEN.app" ]; then
    INSTALLED_APP_PATHS+=("/Applications/YEN.app")
fi
if [ -d "$HOME/Applications/YEN.app" ]; then
    INSTALLED_APP_PATHS+=("$HOME/Applications/YEN.app")
fi

primary_cli_script() {
    if [ -x "$LOCAL_BUILD_CLI" ]; then
        echo "$LOCAL_BUILD_CLI"
        return 0
    fi

    local app_path=""
    local candidate=""
    for app_path in "${INSTALLED_APP_PATHS[@]}"; do
        candidate="$app_path/Contents/Resources/bin/yen"
        if [ -x "$candidate" ]; then
            echo "$candidate"
            return 0
        fi
    done

    return 1
}

touch_shell_integration_bundle() {
    local app_path="$1"
    local shell_base="$app_path/Contents/Resources/yen/shell-integration"

    [ -d "$shell_base" ] || return 1

    touch "$shell_base/zsh/.zshenv" 2>/dev/null || true
    touch "$shell_base/zsh/yen-integration" 2>/dev/null || true
    touch "$shell_base/bash/yen.bash" 2>/dev/null || true
    return 0
}

USER_CONFIG_PATH="$HOME/Library/Application Support/com.yenchat.yen/config.yen"
USER_BACKGROUNDS_DIR="$HOME/Library/Application Support/com.yenchat.yen/backgrounds"
CONFIG_BACKUP_DIR="$HOME/Library/Application Support/yen-config-backups"
CONFIG_BACKUP_PATH=""
# Backups now carry image data, so keep the directory bounded.
CONFIG_BACKUP_KEEP=10

SHELL_TYPE="$(detect_shell_type)"
CLI_SCRIPT="$(primary_cli_script || true)"

# Step 1: Kill running instances (detect and kill ALL instances)
echo "[1/12] Detecting and terminating ALL running YEN instances..."

# Count running instances first
YEN_PIDS=$(pgrep -x "yen" 2>/dev/null || true)
YEN_COUNT=0
if [ -n "$YEN_PIDS" ]; then
    YEN_COUNT=$(printf '%s\n' "$YEN_PIDS" | wc -l | tr -d ' ')
fi
if [ "$YEN_COUNT" -gt 0 ]; then
    echo "  Found $YEN_COUNT running YEN instance(s):"
    # Show each process with its path
    for pid in $YEN_PIDS; do
        PROC_PATH=$(ps -p "$pid" -o comm= 2>/dev/null || echo "unknown")
        echo "    PID $pid: $PROC_PATH"
    done
else
    echo "  No running YEN instances found"
fi

# Gracefully quit via AppleScript
osascript -e "tell application id \"$bundle\" to quit" 2>/dev/null || true
sleep 2

# Stop any remaining instance
pkill -x "yen" 2>/dev/null || true
sleep 1

# Verify all killed
REMAINING=$(pgrep -x "yen" 2>/dev/null | wc -l | tr -d ' ')
if [ "$REMAINING" -gt 0 ]; then
    echo "  ⚠ Warning: $REMAINING instance(s) still running after kill"
    echo "    Attempting SIGKILL..."
    pkill -9 -x "yen" 2>/dev/null || true
    sleep 1
fi

# Final check
FINAL_COUNT=$(pgrep -x "yen" 2>/dev/null | wc -l | tr -d ' ')
if [ "$FINAL_COUNT" -eq 0 ]; then
    echo "  ✓ All YEN instances terminated"
else
    echo "  ✗ $FINAL_COUNT instance(s) could not be killed (may require sudo)"
fi

# Step 1b: Back up config.yen and the backgrounds it references
# Runs AFTER termination: the app flushes its debounced config writes on quit, so
# backing up earlier can capture a file that is missing the user's last edit.
#
# backgrounds/ travels WITH the config. TerminalBackgroundImageStore copies a chosen
# image into that directory and writes the copy's path into config.yen, so restoring
# the config without the directory leaves `background-image` pointing at a file the
# wipe deleted.
echo "[1b/12] Backing up user config..."
if [ -f "$USER_CONFIG_PATH" ]; then
    CONFIG_BACKUP_PATH="$CONFIG_BACKUP_DIR/$(date +%Y%m%d-%H%M%S)"
    if mkdir -p "$CONFIG_BACKUP_PATH" 2>/dev/null &&
        cp "$USER_CONFIG_PATH" "$CONFIG_BACKUP_PATH/config.yen" 2>/dev/null; then
        echo "  ✓ Backed up config.yen to: $CONFIG_BACKUP_PATH"
    else
        CONFIG_BACKUP_PATH=""
        echo "  ✗ Backup FAILED — aborting so settings are not lost"
        echo "    Copy it manually, then rerun:"
        echo "    cp \"$USER_CONFIG_PATH\" ~/Desktop/config.yen.backup"
        exit 1
    fi

    # `cp -R src dst` NESTS into dst when dst already exists (BSD cp). Copying the
    # contents into a pre-made directory is the same result whether or not dst exists.
    if [ -d "$USER_BACKGROUNDS_DIR" ]; then
        if mkdir -p "$CONFIG_BACKUP_PATH/backgrounds" 2>/dev/null &&
            cp -R "$USER_BACKGROUNDS_DIR/." "$CONFIG_BACKUP_PATH/backgrounds/" 2>/dev/null; then
            echo "  ✓ Backed up background images"
        else
            echo "  ✗ Background image backup FAILED — aborting"
            echo "    A restored config.yen would point at deleted images."
            exit 1
        fi
    fi
else
    echo "  • No existing config.yen to back up"
fi

# Step 2: Clear the quarantine flag
echo "[2/12] Clearing the quarantine flag..."
if [ "${#INSTALLED_APP_PATHS[@]}" -gt 0 ]; then
    for app_path in "${INSTALLED_APP_PATHS[@]}"; do
        xattr -dr com.apple.quarantine "$app_path" 2>/dev/null || true
        echo "  ✓ Cleared: $app_path"
    done
else
    echo "  Skipped (no installed YEN.app found in /Applications or ~/Applications)"
fi

# Step 3: Refresh the Launch Services entries
echo "[3/12] Refreshing the Launch Services entries..."
find ~/Library/Developer/Xcode/DerivedData -name "YEN.app" -type d -print0 2>/dev/null | while IFS= read -r -d '' app_path; do
    "$LSREGISTER" -u "$app_path" 2>/dev/null || true
done
if [ -d "$LOCAL_BUILD_APP" ]; then
    "$LSREGISTER" -f "$LOCAL_BUILD_APP" 2>/dev/null || true
    echo "  ✓ Registered this checkout's host build: $LOCAL_BUILD_APP"
fi
for app_path in "${INSTALLED_APP_PATHS[@]}"; do
    "$LSREGISTER" -u "$app_path" 2>/dev/null || true
    "$LSREGISTER" -f "$app_path" 2>/dev/null || true
    echo "  ✓ Registered again: $app_path"
done
echo "  ✓ Done"

# Step 4: Clear Saved Application State
echo "[4/12] Clearing Saved Application State..."
rm -rf ~/Library/Saved\ Application\ State/${bundle}.savedState 2>/dev/null || true
echo "  ✓ Done"

# Step 5: Clear Application preferences
echo "[5/12] Clearing Application preferences..."
rm -f ~/Library/Preferences/${bundle}.plist 2>/dev/null || true
defaults delete ${bundle} 2>/dev/null || true
echo "  ✓ Done"

# Step 6: Clear Application Support (includes config.yen)
echo "[6/12] Clearing Application Support..."
rm -rf ~/Library/Application\ Support/${bundle} 2>/dev/null || true
rmdir ~/.config/yen 2>/dev/null || true
echo "  ✓ Done (config.yen removed)"

# Step 7: Clear Caches directory
echo "[7/12] Clearing Caches directory..."
rm -rf ~/Library/Caches/${bundle} 2>/dev/null || true
echo "  ✓ Done"

# Step 8: Clear Container sandbox data
echo "[8/12] Clearing Container sandbox data..."
rm -rf ~/Library/Containers/${bundle} 2>/dev/null || true
echo "  ✓ Done"

# Step 9: Clear HTTPStorages
echo "[9/12] Clearing HTTPStorages..."
rm -rf ~/Library/HTTPStorages/${bundle} 2>/dev/null || true
echo "  ✓ Done"

# Step 10: Clear WebKit data
echo "[10/12] Clearing WebKit data..."
rm -rf ~/Library/WebKit/${bundle} 2>/dev/null || true
echo "  ✓ Done"

# Step 11: Clear crash and diagnostic reports, named <process>-<date> or <process>_<date>
echo "[11/12] Clearing crash and diagnostic reports..."
rm -rf ~/Library/Logs/DiagnosticReports/yen[-_]* 2>/dev/null || true
rm -rf /Library/Logs/DiagnosticReports/yen[-_]* 2>/dev/null || true
echo "  ✓ Done"

# Step 12: Make macOS and new shells read the installed app again
echo "[12/12] Refreshing the installed app and its shell integration..."
if [ "${#INSTALLED_APP_PATHS[@]}" -gt 0 ]; then
    for app_path in "${INSTALLED_APP_PATHS[@]}"; do
        touch "$app_path" "$app_path/Contents/Info.plist" 2>/dev/null || true
        touch_shell_integration_bundle "$app_path" || true
        echo "  ✓ Refreshed: $app_path"
    done
else
    echo "  Skipped (no installed YEN.app found in /Applications or ~/Applications)"
fi
for shell_config in ~/.zshrc ~/.bashrc; do
    if grep -q '^[[:space:]]*yen()' "$shell_config" 2>/dev/null; then
        echo "  ⚠ Found manual yen() function in $shell_config - remove it unless you want YEN CLI in non-YEN shells"
    fi
done

# Restore config.yen unless --fresh was requested
echo ""
echo "[restore] User config..."
if [ -z "$CONFIG_BACKUP_PATH" ]; then
    echo "  • Nothing to restore (no config.yen existed)"
elif [ "$RESTORE_CONFIG" -eq 0 ]; then
    echo "  • Skipped (--fresh): next launch uses bundled YEN defaults"
    echo "    Backup kept at: $CONFIG_BACKUP_PATH"
else
    mkdir -p "$(dirname "$USER_CONFIG_PATH")" 2>/dev/null || true

    # Restore backgrounds BEFORE the config, so the app never observes a config.yen
    # whose background-image path is not yet on disk.
    if [ -d "$CONFIG_BACKUP_PATH/backgrounds" ]; then
        if mkdir -p "$USER_BACKGROUNDS_DIR" 2>/dev/null &&
            cp -R "$CONFIG_BACKUP_PATH/backgrounds/." "$USER_BACKGROUNDS_DIR/" 2>/dev/null; then
            echo "  ✓ Restored background images"
        else
            echo "  ✗ Background image restore FAILED — restore it manually:"
            echo "    cp -R \"$CONFIG_BACKUP_PATH/backgrounds/.\" \"$USER_BACKGROUNDS_DIR/\""
            exit 1
        fi
    fi

    if cp "$CONFIG_BACKUP_PATH/config.yen" "$USER_CONFIG_PATH" 2>/dev/null; then
        echo "  ✓ Restored config.yen (settings preserved)"
        echo "    Backup kept at: $CONFIG_BACKUP_PATH"
    else
        echo "  ✗ Restore FAILED — restore it manually:"
        echo "    cp \"$CONFIG_BACKUP_PATH/config.yen\" \"$USER_CONFIG_PATH\""
        exit 1
    fi
fi

# Prune old backups, newest first, keeping CONFIG_BACKUP_KEEP.
# Timestamped names sort lexicographically in chronological order.
if [ -d "$CONFIG_BACKUP_DIR" ]; then
    ls "$CONFIG_BACKUP_DIR" 2>/dev/null | sort -r | tail -n +$((CONFIG_BACKUP_KEEP + 1)) |
        while IFS= read -r stale; do
            [ -n "$stale" ] || continue
            rm -rf "$CONFIG_BACKUP_DIR/$stale" 2>/dev/null || true
            echo "  • Pruned old backup: $stale"
        done
fi

# Summary
echo ""
if [ "$RESTORE_CONFIG" -eq 1 ] && [ -n "$CONFIG_BACKUP_PATH" ]; then
    echo "Next launch keeps your config.yen; all other state returns to YEN defaults."
else
    echo "Next launch will use bundled YEN defaults."
fi
echo ""
if [ -d "$LOCAL_BUILD_APP" ]; then
    echo "IMPORTANT: For local testing, use the current repo build directly:"
    echo "  open $LOCAL_BUILD_APP"
    echo ""
fi
echo "If testing an installed app copy, ensure it matches the latest version."
echo ""
if [ -n "$CONFIG_BACKUP_PATH" ]; then
    echo "Config backups live in: $CONFIG_BACKUP_DIR"
    echo "To restore an older one:"
    echo "  cp \"$CONFIG_BACKUP_DIR/<timestamp>/config.yen\" \"$USER_CONFIG_PATH\""
    echo "  cp -R \"$CONFIG_BACKUP_DIR/<timestamp>/backgrounds/.\" \"$USER_BACKGROUNDS_DIR/\""
    echo "Keeping the newest $CONFIG_BACKUP_KEEP backups; older ones are pruned."
fi
echo ""
echo "SHELL INTEGRATION: Close and reopen all terminal windows to reload shell integration files."
echo "  This ensures the bundled shell integration is reloaded."
echo ""
echo "CLI REMEDIATION:"
echo "  1. Inside YEN Terminal, reopening the shell should be enough; no manual wrapper is required."
if [ -n "$CLI_SCRIPT" ]; then
    if [ "$SHELL_TYPE" = "zsh" ] || [ "$SHELL_TYPE" = "bash" ]; then
        echo "  2. In non-YEN shells only, run: \"$CLI_SCRIPT\" init $SHELL_TYPE"
        echo "  3. Add that output to your shell config only if you want external-shell access."
    else
        echo "  2. In non-YEN shells only, use the bundled CLI directly: \"$CLI_SCRIPT\" --version"
        echo "  3. Add $(dirname "$CLI_SCRIPT") to PATH only if you want external-shell access."
    fi
else
    echo "  2. In non-YEN shells only, install or build a YEN.app first, then rerun diagnose-yen-cli.sh."
fi
echo ""

exit 0
