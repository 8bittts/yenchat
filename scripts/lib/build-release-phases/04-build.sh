#!/bin/bash
# Sourced by build-release.sh; shares its working directory, state, and traps.

if [ "$WITHOUT_ENGINE" = true ]; then
    echo "[6/9] No engine library to build..."
else
    echo "[6/9] Building the engine library..."
fi
zip_notify "Build started" "Compiling YEN.app v$VERSION"

# Progress indicator: one line every 30 seconds, and a final line with the build time.
show_progress() {
    local pid=$1
    local start_time=$(date +%s)
    local next_report=$start_time
    # Look at the compiler every second and report every 30. Sleeping the whole
    # 30 s between looks held the build until the next report, up to 30 s after
    # the compiler had ended.
    while kill -0 "$pid" 2>/dev/null; do
        local now=$(date +%s)
        if [ "$now" -ge "$next_report" ]; then
            local elapsed=$((now - start_time))
            local mins=$((elapsed / 60))
            local secs=$((elapsed % 60))
            printf "  Building... %dm %02ds\n" $mins $secs
            next_report=$((now + 30))
        fi
        sleep 1
    done
    # Final elapsed time
    local elapsed=$(($(date +%s) - start_time))
    local mins=$((elapsed / 60))
    local secs=$((elapsed % 60))
    printf "  Build complete (%dm %02ds)\n" $mins $secs
}

is_zig_retryable_flake() {
    local log_file="$1"
    # Transient cache rename/FileNotFound flakes
    grep -Eiq "FileNotFound|file not found|rename" "$log_file" && return 0
    # Transient dependency fetch / network flakes
    grep -Eiq "HttpConnectionClosing|ConnectionResetByPeer|TlsInitializationFailed|unable to connect to server" "$log_file" && return 0
    # xcframework creation failures (stale artifacts, exit code 70)
    grep -Eiq "xcframework.*failure|exited with code 70" "$log_file" && return 0
    return 1
}

clear_zig_build_caches() {
    # A ZIG_GLOBAL_CACHE_DIR of the caller holds other projects' files too.
    rm -rf zig-cache .zig-cache .yen-zig-global-cache
}

run_app_intents_source_guardrails() {
    local findings=""
    local keybind_file="overlays/macos/Sources/Features/App Intents/KeybindIntent.swift"
    local details_file="overlays/macos/Sources/Features/App Intents/GetTerminalDetailsIntent.swift"

    if [ ! -f "$keybind_file" ]; then
        findings=$(append_finding "$findings" "missing file: $keybind_file")
    fi

    if [ ! -f "$details_file" ]; then
        findings=$(append_finding "$findings" "missing file: $details_file")
    elif ! grep -Fq 'Summary("Get \(\.$detail) from \(\.$terminal)")' "$details_file"; then
        findings=$(append_finding "$findings" "GetTerminalDetailsIntent parameterSummary drift detected")
    fi

    evaluate_gate_findings "App Intents source-compatibility" "$findings"
}

echo "  Running App Intents source guardrails..."
if ! run_app_intents_source_guardrails; then
    exit 1
fi

run_zig_build_with_retry() {
    local max_attempts=3
    local attempt=1
    local log_file
    local zig_pid
    local zig_exit

    # Probe the SDK and, on the Xcode 26.4+ arm64e-only .tbd regression, activate a
    # synthetic macOS sysroot + xcrun wrapper so Zig's arm64 MachO linker can resolve
    # libSystem. Full rationale + bypass (YEN_SKIP_ZIG_SDK_WORKAROUND=1) live in
    # scripts/lib/zig-sdk-workaround.sh. setup_ mutates PATH; it is paired with the
    # teardown_zig_sdk_workaround calls below (both exit paths).
    setup_zig_sdk_workaround

    while [ "$attempt" -le "$max_attempts" ]; do
        log_file=$(mktemp)
        echo "  Zig build attempt $attempt/$max_attempts..."

        set +e
        yen_build_engine "$VERSION_SEMVER" > "$log_file" 2>&1 &
        zig_pid=$!
        show_progress "$zig_pid"
        wait "$zig_pid"
        zig_exit=$?
        set -e

        if [ "$zig_exit" -eq 0 ]; then
            rm -f "$log_file"
            # Restore PATH after Zig SDK workaround
            teardown_zig_sdk_workaround
            return 0
        fi

        echo "  ERROR: zig build failed (attempt $attempt/$max_attempts, exit code: $zig_exit)"
        grep -Ei "FileNotFound|file not found|rename|error:" "$log_file" | head -20 || true

        if [ "$attempt" -lt "$max_attempts" ] && is_zig_retryable_flake "$log_file"; then
            echo "  Retrying after cache cleanup (detected retryable build flake)..."
            clear_zig_build_caches
            rm -rf macos/*.xcframework
            rm -f "$log_file"
            attempt=$((attempt + 1))
            continue
        fi

        echo "  Zig build log:"
        cat "$log_file"
        rm -f "$log_file"
        # Restore PATH even on failure
        teardown_zig_sdk_workaround
        return "$zig_exit"
    done
}

# Run zig build with retry for transient Zig cache rename/FileNotFound flakes.
if [ "$WITHOUT_ENGINE" != true ]; then
    cd ghostty
    if ! run_zig_build_with_retry; then
        cd "$SCRIPT_DIR/.."
        exit 1
    fi
    cd "$SCRIPT_DIR/.."
fi

echo ""
echo "[7/9] Building YEN.app (yen-app/YEN.xcodeproj, ReleaseLocal)..."
HOST_BUILD_OPTIONS=(--clean)
if [ "$LOCAL_BUILD" = true ]; then
    HOST_BUILD_OPTIONS=(--incremental)
fi
if [ "$WITHOUT_ENGINE" = true ]; then
    HOST_BUILD_OPTIONS=(--without-engine "${HOST_BUILD_OPTIONS[@]}")
fi
if ! yen_build_host "$YEN_HOST_WORK" "${HOST_BUILD_OPTIONS[@]}"; then
    exit 1
fi

echo ""
