#!/bin/bash
# Verify `yen sessions --host` end to end against a private loopback sshd.
#
# Usage: scripts/manual/35-verify-remote-attach-loopback.sh [--old-cli <path to a yen without --porcelain>] [--control]
#
# Stands in for a second Mac: an unprivileged sshd on 127.0.0.1 with a
# temporary host key and authorized_keys, a throwaway home whose
# Applications/YEN.app runs this checkout's CLI, and a real session started
# with the vendored zmx. It measures each failure class through the real ssh,
# lists the session, then attaches through a pty, cuts the link twice (sshd
# child killed, then stopped until keepalives fire) and requires the same
# session to come back. Nothing outside the temporary directory changes, the
# sshd reads nothing in ~/.ssh, and neither the system sshd nor Tailscale is
# used. Exits 0 only when every check passes.
#
# YEN_LOOPBACK_CLI and YEN_LOOPBACK_ZMX name another CLI and zmx, such as an
# installed app's bundled copies; the checkout's are the default. --control
# breaks one input of each group of checks, so each group must fail: the
# unknown host gets the trusted key, the jump case goes through the jump host
# that refuses the key, no session is started before the listing, and the id
# the attach asks for has a live session.
set -u
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
yen="${YEN_LOOPBACK_CLI:-$repo/yen-cli/bin/yen}"
zmx="${YEN_LOOPBACK_ZMX:-$repo/yen-terminal/customizations/vendor/zmx/zmx}"
probe="$repo/scripts/manual/35-remote-attach-probe.pl"
old_cli=""
control=0
while [[ $# -gt 0 ]]; do
    case "$1" in
        --old-cli) [[ -n "${2:-}" ]] || { echo "usage: $0 [--old-cli <yen>] [--control]" >&2; exit 2; }; old_cli="$2"; shift 2 ;;
        --control) control=1; shift ;;
        *) echo "usage: $0 [--old-cli <yen>] [--control]" >&2; exit 2 ;;
    esac
done
[[ -x "$yen" ]] || { echo "FAIL: CLI missing at $yen" >&2; exit 1; }
[[ -x "$zmx" ]] || { echo "FAIL: vendored zmx missing at $zmx" >&2; exit 1; }
for name in $(env | sed -n 's/^\(ZMX_[A-Za-z_]*\)=.*/\1/p'); do unset "$name"; done

# Short: zmx sockets live under the fake home and cap at 103 bytes.
base="$(mktemp -d /tmp/yrl.XXXXXXXX)"
home="$base/h"
sshd_pid=""
session="$(uuidgen)"
missing="$(uuidgen)"
failures=0
cleanup() {
    for id in "$session" "$missing"; do
        [[ -S "$home/.local/state/yen/zmx/$id" ]] && env -i HOME="$home" ZMX_DIR="$home/.local/state/yen/zmx" "$zmx" kill "$id" > /dev/null 2>&1
    done
    [[ -n "$sshd_pid" ]] && kill "$sshd_pid" 2> /dev/null
    rm -r -f "$base"
}
trap cleanup EXIT

check() {
    local label="$1" expected="$2" actual="$3"
    if [[ "$actual" == "$expected" ]]; then
        : > "$base/list.err"
        echo "PASS: $label ($actual)"
    else
        echo "FAIL: $label: expected $expected, got $actual"
        [[ -s "$base/list.err" ]] && sed 's/^/    /' "$base/list.err"
        failures=$((failures + 1))
    fi
}

ssh-keygen -q -t ed25519 -N '' -f "$base/host_key"
ssh-keygen -q -t ed25519 -N '' -f "$base/client_key"
ssh-keygen -q -t ed25519 -N '' -f "$base/other_key"
cp "$base/client_key.pub" "$base/authorized_keys"
mkdir -p "$home/Applications/YEN.app/Contents/Resources/bin" "$home/.local/state/yen/zmx" "$home/Applications/Old.app/Contents/Resources/bin"
chmod 700 "$home/.local/state/yen/zmx"
# A wrapper, not a symlink: bin/yen finds its resources next to its real path.
printf '#!/bin/bash\nexec %q "$@"\n' "$yen" > "$home/Applications/YEN.app/Contents/Resources/bin/yen"
[[ -n "$old_cli" ]] && printf '#!/bin/bash\nexec %q "$@"\n' "$old_cli" > "$home/Applications/Old.app/Contents/Resources/bin/yen"
chmod 755 "$home"/Applications/*.app/Contents/Resources/bin/yen 2> /dev/null

for attempt in 1 2 3 4 5; do
    port=$((20000 + RANDOM % 40000))
    cat > "$base/sshd_config" << EOF
Port $port
ListenAddress 127.0.0.1
HostKey $base/host_key
AuthorizedKeysFile $base/authorized_keys
PidFile $base/sshd.pid
UsePAM no
StrictModes no
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitUserRC no
SetEnv HOME=$home
EOF
    if /usr/sbin/sshd -f "$base/sshd_config" -E "$base/sshd.log"; then
        sleep 0.5
        sshd_pid="$(cat "$base/sshd.pid" 2> /dev/null)"
        [[ -n "$sshd_pid" ]] && break
    fi
done
[[ -n "$sshd_pid" ]] || { echo "FAIL: unprivileged sshd did not start; see $base/sshd.log" >&2; cat "$base/sshd.log" >&2; exit 1; }
echo "sshd pid $sshd_pid on 127.0.0.1:$port"

echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "$base/host_key.pub")" > "$base/known_hosts"
echo "[127.0.0.1]:$port $(cut -d' ' -f1,2 "$base/other_key.pub")" > "$base/known_hosts_changed"
: > "$base/known_hosts_empty"
ssh_config() {
    cat << EOF
Host yen-loop
  HostName 127.0.0.1
  Port ${3:-$port}
  IdentityFile $1
  IdentitiesOnly yes
  UserKnownHostsFile $2
  GlobalKnownHostsFile /dev/null
EOF
}
ssh_config "$base/client_key" "$base/known_hosts" > "$base/ssh_ok"
if [[ $control -eq 1 ]]; then
    ssh_config "$base/client_key" "$base/known_hosts" > "$base/ssh_unknown"
else
    ssh_config "$base/client_key" "$base/known_hosts_empty" > "$base/ssh_unknown"
fi
ssh_config "$base/client_key" "$base/known_hosts_changed" > "$base/ssh_changed"
ssh_config "$base/other_key" "$base/known_hosts" > "$base/ssh_denied"
ssh_config "$base/client_key" "$base/known_hosts" "$((port == 65535 ? port - 1 : port + 1))" > "$base/ssh_refused"
# The user's own ssh config must not break the fixed command: a RemoteCommand,
# a forced tty, a forward that cannot bind, and a jump host.
{ ssh_config "$base/client_key" "$base/known_hosts"; echo "  RemoteCommand echo hijacked"; } > "$base/ssh_remotecommand"
{ ssh_config "$base/client_key" "$base/known_hosts"; echo "  RequestTTY force"; } > "$base/ssh_tty"
{ ssh_config "$base/client_key" "$base/known_hosts"; printf '  ExitOnForwardFailure yes\n  LocalForward 127.0.0.1:%s 127.0.0.1:%s\n' "$port" "$port"; } > "$base/ssh_forward"
{
    ssh_config "$base/client_key" "$base/known_hosts" | sed 's/^Host yen-loop$/Host yen-jump/'
    ssh_config "$base/client_key" "$base/known_hosts"
    echo "  ProxyJump yen-jump"
} > "$base/ssh_jump"
# Control: a jump host that refuses the key must break the listing, which proves it is on the path.
sed '/^Host yen-loop$/,$!s|IdentityFile .*|IdentityFile '"$base"'/other_key|' "$base/ssh_jump" > "$base/ssh_badjump"
for variant in ok unknown changed denied refused remotecommand tty forward jump badjump; do
    printf '#!/bin/bash\nexec /usr/bin/ssh -F %q "$@"\n' "$base/ssh_$variant" > "$base/bin-$variant"
    chmod 755 "$base/bin-$variant"
done

listing() {
    YEN_SSH_BIN="$base/bin-$1" YEN_REMOTE_APP="$home/Applications/${2:-YEN}.app" \
        "$yen" sessions list --host yen-loop --porcelain > "$base/list.out" 2> "$base/list.err"
    echo $?
}

echo "== failure classes through the real ssh"
check "unknown host key under BatchMode" 11 "$(listing unknown)"
check "changed host key" 15 "$(listing changed)"
check "no key signs in without a prompt" 16 "$(listing denied)"
check "connection refused" 10 "$(listing refused)"
check "YEN not installed on the peer" 12 "$(listing ok Absent)"
if [[ -n "$old_cli" ]]; then
    check "YEN without --porcelain on the peer" 13 "$(listing ok Old)"
else
    echo "SKIP: YEN without --porcelain (pass --old-cli)"
fi

echo "== the user's ssh config"
check "RemoteCommand in the config" 0 "$(listing remotecommand)"
check "RequestTTY force in the config" 0 "$(listing tty)"
check "a LocalForward that cannot bind" 0 "$(listing forward)"
if [[ $control -eq 1 ]]; then
    check "ProxyJump through a jump host" 0 "$(listing badjump)"
else
    check "ProxyJump through a jump host" 0 "$(listing jump)"
fi
check "control: the jump host is on the path (its key refused)" 16 "$(listing badjump)"
/usr/bin/ssh -F "$base/ssh_forward" -o BatchMode=yes yen-loop true > /dev/null 2>&1
check "control: plain ssh with that LocalForward fails" 255 "$?"

echo "== list and attach"
start_ticks() {
    env -i PATH="$PATH" HOME="$home" ZMX_DIR="$home/.local/state/yen/zmx" "$zmx" run "$1" -d \
        /bin/bash --noprofile --norc -c 'i=0; while :; do i=$((i + 1)); echo tick-$i; sleep 1; done' > /dev/null
    sleep 1
}
[[ $control -eq 1 ]] || start_ticks "$session"
check "list" 0 "$(listing ok)"
started="$(awk -F'\t' -v id="$session" '$1 == id { print $3 }' "$base/list.out")"
check "session listed as detached" detached "$(awk -F'\t' -v id="$session" '$1 == id { print $2 }' "$base/list.out")"

for cut in kill stall; do
    YEN_SSH_BIN="$base/bin-ok" YEN_REMOTE_APP="$home/Applications/YEN.app" \
        /usr/bin/perl "$probe" "$yen" "$session" "$sshd_pid" "$cut" "$base/probe.log"
    check "reattach after the link is cut ($cut)" 0 "$?"
done
cat "$base/probe.log"

check "list after reconnects" 0 "$(listing ok)"
check "same session, same start time" "$started" "$(awk -F'\t' -v id="$session" '$1 == id { print $3 }' "$base/list.out")"

echo "== an attach never creates a session"
[[ $control -eq 1 ]] && start_ticks "$missing"
YEN_SSH_BIN="$base/bin-ok" YEN_REMOTE_APP="$home/Applications/YEN.app" \
    /usr/bin/perl -e 'alarm 20; exec @ARGV or exit 127' "$yen" sessions attach --host yen-loop "$missing" < /dev/null > "$base/list.out" 2> "$base/list.err"
check "attach to a session the peer does not have" 14 "$?"
check "the attach created no socket on the peer" absent "$([[ -S "$home/.local/state/yen/zmx/$missing" ]] && echo socket || echo absent)"

echo "failures=$failures"
[[ $failures -eq 0 ]]
