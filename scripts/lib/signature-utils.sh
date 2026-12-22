#!/bin/bash
# signature-utils.sh — Ed25519 file signatures, architectures and app signatures

# An openssl that can check an Ed25519 signature; the one of macOS cannot.
resolve_signature_openssl() {
    local candidate
    for candidate in \
        "${YEN_SIGNATURE_OPENSSL_BIN:-}" \
        /opt/homebrew/bin/openssl \
        /opt/homebrew/opt/openssl@3/bin/openssl \
        /usr/local/bin/openssl \
        /usr/local/opt/openssl@3/bin/openssl \
        /opt/local/bin/openssl \
        "$(command -v openssl || true)" \
        /usr/bin/openssl; do
        [ -x "$candidate" ] || continue
        if grep -q -- '-rawin' <<< "$("$candidate" pkeyutl -help 2>&1)"; then
            printf '%s\n' "$candidate"
            return 0
        fi
    done
    return 1
}

read_signature_file_body() {
    local signature_body
    signature_body=$(tr -d '[:space:]' < "$1") || return 1
    if ! grep -Eq '^[A-Za-z0-9+/=]+$' <<< "$signature_body"; then
        echo "  signature check: $1 holds no base64 text" >&2
        return 1
    fi
    printf "%s" "$signature_body"
}

# verify_signed_file_with_public_key <file> <signature> <public key>, both in
# base64. A failure states its reason on stderr.
verify_signed_file_with_public_key() {
    local openssl_bin verify_dir output status=0

    if ! openssl_bin=$(resolve_signature_openssl); then
        echo "  signature check: no openssl with Ed25519 support" >&2
        return 1
    fi
    verify_dir=$(mktemp -d) || return 1
    base64 --decode <<< "$2" > "$verify_dir/signature" 2>/dev/null || true
    # An Ed25519 key in DER form is this prefix and its 32 bytes.
    {
        printf '\060\052\060\005\006\003\053\145\160\003\041\000'
        base64 --decode <<< "$3" 2>/dev/null || true
    } > "$verify_dir/key.der"
    if [ "$(stat -f%z "$verify_dir/signature")" != 64 ] || [ "$(stat -f%z "$verify_dir/key.der")" != 44 ]; then
        echo "  signature check: the signature or the public key has a wrong length" >&2
        status=1
    elif ! output=$("$openssl_bin" pkeyutl -verify -rawin -pubin -keyform DER -inkey "$verify_dir/key.der" \
        -in "$1" -sigfile "$verify_dir/signature" 2>&1); then
        echo "  signature check: $1: $output" >&2
        status=1
    fi
    rm -rf "$verify_dir"
    return "$status"
}

verify_signed_file_with_signature_file() {
    local payload_path="$1"
    local signature_path="$2"
    local public_key_b64="$3"
    local signature_body

    signature_body=$(read_signature_file_body "$signature_path") || return 1
    verify_signed_file_with_public_key "$payload_path" "$signature_body" "$public_key_b64"
}

# assert_arm64_only_binary <path> — 0 when the file is a Mach-O binary whose
# only architecture is arm64, non-zero otherwise (including a missing file).
#
# YEN requires macOS 27, which runs only on Apple silicon, so any other slice in
# the bundle is dead weight that still has to be signed, scanned and shipped.
# `lipo -archs` is authoritative: `file <path> | grep -q arm64` also passes a
# fat binary that carries x86_64 or arm64e beside arm64.
assert_arm64_only_binary() {
    local binary_path="$1"

    [ -f "$binary_path" ] || return 1
    [ "$(lipo -archs "$binary_path" 2>/dev/null || echo "")" = "arm64" ]
}

# app_entitlements_issue <app> <entitlements file>: the signed app has exactly
# the entitlements of the file. A build before its release signature also has
# development ones, which no release may ship.
app_entitlements_issue() {
    local expected actual
    expected=$(plutil -convert json -r -o - "$2" 2>/dev/null) || expected=""
    actual=$(codesign -d --entitlements - --xml "$1" 2>/dev/null | plutil -convert json -r -o - - 2>/dev/null) || actual=""
    if [ -z "$expected" ] || [ "$actual" != "$expected" ]; then
        echo "the app's entitlements are not those of $(basename "$2")"
        return 1
    fi
    echo "RAN|app-entitlements|count=$(grep -c '" : ' <<< "$actual")"
}

app_cdhash() {
    codesign -dvvv "$1" 2>&1 | sed -n 's/^CDHash=//p'
}

# release_image_app_issue <dmg> <app>: the image holds that app. The code hash
# covers the seal over every file, and the strict check compares the files of
# the image with it.
release_image_app_issue() {
    local mount image_app out shipped checked status=1
    mount=$(mktemp -d "${TMPDIR:-/tmp}/yen-release-image.XXXXXX") || return 1
    if ! out=$(hdiutil attach -readonly -nobrowse -noautoopen -mountpoint "$mount" "$1" 2>&1); then
        rmdir "$mount"
        echo "could not mount $(basename "$1"): $out"
        return 1
    fi
    image_app="$mount/YEN.app"
    checked=$(app_cdhash "$2") || checked=""
    shipped=$(app_cdhash "$image_app") || shipped=""
    if ! out=$(codesign --verify --deep --strict "$image_app" 2>&1); then
        echo "the app in the image has no valid signature: $out"
    elif [ -z "$shipped" ] || [ "$shipped" != "$checked" ]; then
        echo "the image holds another app than the one checked: ${shipped:-no hash}, not ${checked:-no hash}"
    else
        echo "RAN|release-image-app|cdhash=$shipped"
        status=0
    fi
    hdiutil detach "$mount" -force >/dev/null 2>&1 || { echo "could not detach $mount"; return 1; }
    rmdir "$mount" 2>/dev/null || true
    return "$status"
}
