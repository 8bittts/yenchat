// How a pane fragment's trap gets its work done promptly without doing the
// work in the trap (`_docs/16-rebuild.md` → Session survival in the guest). The work runs in the line editor's normal context, never from a
// signal handler, because a trap that writes through stdio or forks can wedge
// the shell when it lands inside another write. The once-a-second `sched`
// beat alone is not enough: every signal restarts the line editor's wait, so
// signals that come faster than once a second (a burst of `SIGWINCH` during a
// resize, or of looks) hold the beat back for as long as they last.
//
// So the trap also writes one byte, with `syswrite` (one write(2), no stdio),
// into a FIFO that the shell itself holds open for reading and writing, and a
// `zle -F` handler on that FIFO runs the work as soon as the line editor
// polls. The shell is its own writer, so no process is added to any census;
// the FIFO is close-on-exec, so no child inherits it; and at most one byte is
// pending, so the write never blocks. Until the FIFO is set up the trap writes
// nothing and the beat does the work.

const PREFIX = /^[a-z]{2}$/;
const PATH = /^[A-Za-z0-9._/$-]+$/;

/**
 * The pieces for the fragment whose names start `_yen_<p>_`. The fragment
 * declares `_yen_<p>_pend=1 _yen_<p>_wake=-1` as integers, defines
 * `_yen_<p>_work`, runs `setup` once in its precmd function after loading
 * `zsh/system`, defines `functions` at its top level, and calls
 * `_yen_<p>_nudge` from each trap after counting.
 */
export function paneWake(
	p: string,
	fifo: string,
): { setup: string; functions: string } {
	if (!PREFIX.test(p) || !PATH.test(fifo)) throw new Error("unsafe pane wake");
	const v = `_yen_${p}`;
	return {
		setup: `  [[ -p "${fifo}" ]] || command mkfifo -m 600 "${fifo}"
  sysopen -r -w -o cloexec,nonblock -u ${v}_wake "${fifo}" && zle -F $${v}_wake ${v}_woken && ${v}_pend=0
`,
		functions: `${v}_nudge() {
  (( ${v}_pend )) && return 0
  ${v}_pend=1
  syswrite -o $${v}_wake w
  return 0
}
${v}_woken() {
  local junk
  if [[ -n "$2" ]]; then
    zle -F $1
    ${v}_pend=1
    return 0
  fi
  sysread -i $1 -s 64 junk
  ${v}_pend=0
  ${v}_work
}
`,
	};
}
