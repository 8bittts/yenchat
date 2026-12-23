#!/bin/bash
# earlier-copy.sh <release image> <new image> <version> [identity]
#
# Put the app of a release image into a new image under an earlier version, so
# a guest can take the release through the release's own updater
# (125-guest-rehearsal.ts --run ur-next). Only the 2 version numbers change, so
# only the app's outer signature is made again; each nested one stays.
# For a disposable guest only: the copy is not notarized and is never published.
set -euo pipefail

[ $# -ge 3 ] || { echo "usage: $0 <release image> <new image> <version> [identity]" >&2; exit 2; }
image=$1 out=$2 version=$3
source "$(dirname "${BASH_SOURCE[0]}")/../../lib/signing-constants.sh"
identity=${4:-$SIGNING_IDENTITY}
[[ "$version" =~ ^[1-9]\.[0-9]{3}$ ]] || { echo "ERROR: unsafe version $version" >&2; exit 1; }
[ ! -e "$out" ] || { echo "ERROR: $out exists" >&2; exit 1; }

work=$(mktemp -d)
trap '/usr/bin/hdiutil detach "$work/mnt" > /dev/null 2>&1 || true; /bin/rm -rf "$work"' EXIT
/usr/bin/hdiutil attach -nobrowse -readonly -mountpoint "$work/mnt" "$image" > /dev/null
mkdir "$work/new"
app="$work/new/YEN.app"
/usr/bin/ditto "$work/mnt/YEN.app" "$app"
/usr/bin/hdiutil detach "$work/mnt" > /dev/null

plist="$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString $version" "$plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${version/./}" "$plist"
/usr/bin/codesign --force --sign "$identity" --timestamp=none \
	--preserve-metadata=identifier,entitlements,flags,runtime "$app"
/usr/bin/codesign --verify --deep --strict "$app"
/usr/bin/hdiutil create -quiet -volname YEN -srcfolder "$work/new" -format UDZO "$out"
echo "RAN|earlier-copy|version=$version"
