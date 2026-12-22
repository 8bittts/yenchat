#!/bin/bash
# The Macs that Hosts lists in the guest sitting (`_docs/16-rebuild.md` → One
# sitting at the guest's screen): a stand-in for Tailscale that names 5 Macs of
# a network that never exists (RFC 5737), and one for ssh that refuses 4 of
# them as a real one would and answers for "Loop Mac" in a home of its own, with
# one session. No key, no listener and no address of a real Mac.
#
#   /bin/bash -s -- <folder that does not exist> <YEN.app> < sitting-hosts.sh
#
# Prints the options that `open` needs for YEN.
set -euo pipefail
D="${1:?folder}"
APP="${2:?app}"
BIN="$D/Applications/YEN.app/Contents/Resources/bin"
SESSION="6F1D2C3B-0A4E-4F5A-9B8C-1D2E3F4A5B6C"
test -x "$APP/Contents/Resources/bin/zmx"
mkdir "$D"
mkdir -p "$BIN" "$D/.local/state/yen/zmx"
chmod 700 "$D/.local/state/yen/zmx"

peers=""
i=0
for name in "Loop Mac" "Trust Mac" "Key Mac" "Approve Mac" "Broken Mac"; do
    peers="$peers${peers:+,}\"n$i\":{\"ID\":\"n$i\",\"HostName\":\"$name\",\"DNSName\":\"\",\"OS\":\"macOS\",\"UserID\":1,\"TailscaleIPs\":[\"192.0.2.1$i\"],\"Online\":true,\"PeerAPIURL\":[\"http://192.0.2.1$i:1\"]}"
    i=$((i + 1))
done
printf '{"BackendState":"Running","Self":{"ID":"self","UserID":1},"Peer":{%s}}\n' "$peers" > "$D/status.json"

cat > "$D/tailscale" <<EOF
#!/bin/bash
exec /bin/cat "$D/status.json"
EOF
# The CLI ends its call with the Mac and the command for it.
cat > "$D/ssh" <<EOF
#!/bin/bash
target="\${@:\$#-1:1}"
case "\$target" in
192.0.2.10) cd "$D" && exec /usr/bin/env -i HOME="$D" TERM="\${TERM:-xterm-256color}" LANG=en_US.UTF-8 PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/sh -c "\${@:\$#}" ;;
192.0.2.11) echo "Host key verification failed." >&2; exit 255 ;;
192.0.2.12) echo "Permission denied (publickey)." >&2; exit 255 ;;
192.0.2.13) echo "# Tailscale SSH requires an additional check." >&2; exit 255 ;;
*) echo "broken" >&2; exit 1 ;;
esac
EOF
cat > "$BIN/yen" <<EOF
#!/bin/bash
exec "$APP/Contents/Resources/bin/yen" "\$@"
EOF
chmod 755 "$D/tailscale" "$D/ssh" "$BIN/yen"

cd "$D"
/usr/bin/env -i HOME="$D" ZMX_DIR="$D/.local/state/yen/zmx" PATH=/usr/bin:/bin \
    "$APP/Contents/Resources/bin/zmx" run "$SESSION" -d /bin/bash --norc > /dev/null
for _ in $(seq 50); do
    test -S "$D/.local/state/yen/zmx/$SESSION" && break
    sleep 0.1
done
test -S "$D/.local/state/yen/zmx/$SESSION"
echo "--env YEN_TAILSCALE_BIN=$D/tailscale --env YEN_SSH_BIN=$D/ssh --env YEN_REMOTE_APP=$D/Applications/YEN.app"
