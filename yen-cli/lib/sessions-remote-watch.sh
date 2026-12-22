#!/bin/bash
# The stderr watcher of a `yen sessions --host` ssh run (lib/sessions-remote.sh,
# remote_run_watched): sessions-remote-watch.sh <ssh pid> <scratch dir> <list|attach> <text> [<marked>] [<banner shown>] [<parent seconds>]
#
# Tailscale SSH under a `check` rule whose approval is due holds sign-in and
# sends an auth banner with an approval link, which ssh prints on
# stderr. list: on the banner, mark <scratch>/check and end ssh, because a
# listing cannot be approved. attach: from the banner until sign-in (the
# LocalCommand marker <scratch>/connected), copy each new line of stderr to
# this process's stderr, the terminal, so the link shows while ssh waits, and
# record how many lines were shown in <scratch>/shown. An attach's watcher
# ends at sign-in whether or not a banner came, so a connected pane runs no
# poll: about one iteration per 0.2 seconds of sign-in, then none. It never opens the link
# or answers anything, and it ends with ssh or when the scratch directory goes.
#
# attach with <marked> 1 (the CLI showed the reconnecting mark): until sign-in,
# write the mark to stdout, the pane, every 10 seconds, because the engine
# drops it after 15 and a check can hold sign-in for 30 minutes. If sign-in
# came while it wrote, clear it again, since the LocalCommand's clear may have
# gone first.
#
# attach with <banner shown> 1 (an earlier connection of this attach showed
# the banner): the banner's "# " lines are not copied again, since a
# connection made while the check is pending gets the same link. In every
# attach, OpenSSH's own sign-in timeout line is not copied: the CLI connects
# again into the pending check (sessions-remote.sh, check_still_pending).
child=$1 scratch=$2 mode=$3 text=$4 marked=${5:-0} banner_shown=${6:-0} shown=0 seen=0
# Share the attaching shell's clock across watcher processes. The deadline
# survives SSH retries and is cleared only after sign-in.
SECONDS=${7:-0}
renew=$((SECONDS + 10))
deadline=""
[ -f "$scratch/check-deadline" ] && read -r deadline < "$scratch/check-deadline"
drop=(-e '/^Connection to .* timed out$/d' -e '/^Timeout, server .* not responding/d')
[ "$banner_shown" = 1 ] && drop+=(-e '/^# /d')
# Copy stderr lines not shown yet to the terminal (attach, after the banner).
copy_new_lines() {
    total=$(wc -l < "$scratch/err")
    total=$((total))
    if [ "$total" -gt "$shown" ]; then
        sed -n "$((shown + 1)),${total}p" "$scratch/err" \
            | LC_ALL=C sed -e $'s/\r$//' "${drop[@]}" \
                -e 's/[[:cntrl:]]/?/g' -e $'s/\xc2[\x80-\x9f]/?/g' >&2
        shown=$total
        echo "$shown" > "$scratch/shown"
    fi
}

while [ -d "$scratch" ]; do
    # Read stderr once after a fast exit so a pending retry cannot hide a
    # banner that arrived between polls.
    running=1
    kill -0 "$child" 2> /dev/null || running=0
    # Read before the banner check, so lines that came with sign-in are copied.
    signed_in=0
    [ -e "$scratch/connected" ] && signed_in=1
    if [ "$seen" = 0 ] && [ -s "$scratch/err" ] && LC_ALL=C grep -qF "$text" "$scratch/err"; then
        seen=1
        if [ "$mode" = list ]; then
            [ "$running" = 1 ] || exit 0
            : > "$scratch/check"
            kill -TERM "$child" 2> /dev/null
            exit 0
        fi
        if [ -z "$deadline" ]; then
            wait_limit=${YEN_SSH_CHECK_WAIT:-1800}
            deadline=$((SECONDS + 10#$wait_limit))
            echo "$deadline" > "$scratch/check-deadline"
        fi
    fi
    [ "$seen" = 1 ] && copy_new_lines
    # After sign-in no banner can come: an attach's watcher has nothing left
    # to do, so it ends here instead of polling for the life of the session.
    [ "$mode" = attach ] && [ "$signed_in" = 1 ] && exit 0
    [ "$running" = 1 ] || exit 0
    if [ -n "$deadline" ] && [ "$SECONDS" -ge "$deadline" ] && [ ! -e "$scratch/connected" ]; then
        : > "$scratch/check"
        kill -TERM "$child" 2> /dev/null
        exit 0
    fi
    if [ "$mode" = attach ] && [ "$marked" = 1 ]; then
        if [ "$SECONDS" -ge "$renew" ]; then
            renew=$((SECONDS + 10))
            printf '\033]9;4;4;0\007'
            [ -e "$scratch/connected" ] && printf '\033]9;4;0\007'
        fi
    fi
    /bin/sleep 0.2
done
