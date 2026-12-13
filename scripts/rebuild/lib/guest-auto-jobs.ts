// The programs of the automation runs (`_docs/16-rebuild.md` → Shells,
// AppleScript and cycles in the guest). Each one runs inside a pane of the app
// under test or beside it in the clone, and writes `key=value` lines.
//
// A pane whose folder has a job (`job/<folder>.sh`) runs it in the foreground
// at its first prompt, so a program gets the pane's own terminal and the app
// as its responsible process, and no key, mouse or clipboard event is sent.

import { sessionsRcFragment, ZMX_STATE } from "./guest-sessions";

/** Where the programs find the app, the peer copy and the run's folders. */
export interface Places {
	app: string;
	/** The second copy of the app under test that `YEN_REMOTE_APP` names. */
	peer: string;
	/** The folder of `guest-sessions.ts`: `work/<label>` and `p/<shell pid>`. */
	se: string;
	au: string;
	/** The loopback SSH server's folder (`sshServerScript`). */
	ssh: string;
}

/** The commands both integrations wrap (12-commands: Integrated shells wrap). */
export const WRAPPED = [
	"btop",
	"monitor",
	"resources",
	"fastfetch",
	"fetch",
	"fast",
	"bios",
	"browse",
	"files",
	"fm",
	"yengit",
	"lazygit",
	"gitlazy",
	"gityen",
] as const;
export const RETIRED = ["chat", "mail", "email", "calendar"] as const;
/** The bundled tools a wrapper starts; each prints its version and ends. lazygit asks git for its version first, so the run's stand-ins come first on their PATH. */
export const TOOLS = ["btop", "fastfetch", "lazygit", "browse"] as const;

/**
 * What a shell says of itself at its first prompt, in the syntax bash 3.2 and
 * zsh share. It ends in the folder `sub`, so the next prompt reports a folder
 * that the shell did not start in.
 */
export const shellFacts = (p: Places) => `_au_fn() {
  case "$(type "$1" 2> /dev/null)" in *function*) return 0 ;; *) return 1 ;; esac
}
_au_count() {
  local n=0 w
  for w in "$@"; do if _au_fn "$w"; then n=$((n + 1)); fi; done
  echo "$n"
}
_au_facts() {
  local label="\${PWD##*/}" bin="\${YEN_RESOURCES_DIR%/*}/bin" t rc login=0
  local out="${p.au}/out/shell-$label"
  if [ -n "\${ZSH_VERSION:-}" ]; then [[ -o login ]] && login=1; else shopt -q login_shell && login=1; fi
  {
    echo "pid=$$"
    echo "session=\${ZMX_SESSION:-none}"
    echo "surface=\${YEN_SURFACE_ID:-none}"
    echo "kind=\${ZSH_VERSION:+zsh}\${BASH_VERSION:+bash}"
    echo "login=$login"
    echo "wrappers=$(_au_count ${WRAPPED.join(" ")})"
    echo "retired=$(_au_count ${RETIRED.join(" ")})"
    rc=none; if _au_fn chat; then chat > /dev/null 2>&1; rc=$?; fi
    echo "retired_exit=$rc"
    if _au_fn y; then echo "y=yes"; else echo "y=no"; fi
    if _au_fn __yen_precmd || _au_fn _yen_precmd; then echo "hooks=yes"; else echo "hooks=no"; fi
    case ":$PATH:" in *":$bin:"*) echo "path=yes" ;; *) echo "path=no" ;; esac
    echo "term=\${TERM:-none}"
    echo "version=\${TERM_PROGRAM_VERSION:-none}"
    infocmp -x "$TERM" > /dev/null 2>&1; echo "terminfo=$?"
    ( unset TERMINFO TERMINFO_DIRS; infocmp -x "$TERM" > /dev/null 2>&1; echo "terminfo_unset=$?" )
    for t in ${TOOLS.join(" ")}; do
      if _au_fn "$t"; then
        ( PATH="${p.au}/stub:$PATH"; "$t" --version ) > "$out.$t" 2>&1 < /dev/null; rc=$?
        echo "tool_$t=$rc|$(shasum -a 256 < "$out.$t" | cut -d' ' -f1)"
      else echo "tool_$t=none|none"; fi
    done
  } > "$out.new"
  cd "$PWD/sub" && command mv "$out.new" "$out.txt"
}
`;

/** Run the folder's job once, then say that it ended. */
const runJob = (p: Places, folder: string) =>
	`if [ -f "${p.au}/job/${folder}.sh" ] && [ ! -e "${p.au}/out/${folder}.done" ]; then /bin/sh "${p.au}/job/${folder}.sh"; echo "$?" > "${p.au}/out/${folder}.done"; fi`;

/**
 * The `.bash_profile`. Apple's bash gets no automatic integration
 * (`shell_integration.zig`, `detectShell`), so `bash-plain` stays bare,
 * `bash-source` sources the bundled integration, `bash-init` evaluates
 * `yen init bash`, and `zsh-init` becomes an external zsh.
 */
export const bashProfile = (
	p: Places,
) => `export YEN_IDE_AUTO_CONTEXT=0 BASH_SILENCE_DEPRECATION_WARNING=1
case "\${PWD##*/}" in
  bash-source) . "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash" ;;
  bash-init) eval "$("\${YEN_RESOURCES_DIR%/*}/bin/yen" init bash)" ;;
  zsh-init) exec /bin/zsh -l ;;
esac
. "${p.au}/bin/shell-facts.sh"
_au_first() {
  local label="\${PWD##*/}"
  [ -z "\${_au_ran:-}" ] || return 0
  _au_ran=1
  _au_facts
  ${runJob(p, "$label")}
}
if [ -n "\${precmd_functions+x}" ]; then precmd_functions+=(_au_first); else PROMPT_COMMAND=_au_first; fi
`;

/**
 * The `.zshrc`: the nonce, counter and traps of the session runs, a command
 * that answers with the nonce's digest on the terminal and in `say.txt`, the
 * shell facts for a `zsh-` folder, and the folder's job. Bracketed paste is
 * off, so text that AppleScript inputs ends a line as a typed one does.
 */
export const zshRc = (p: Places) => `export YEN_IDE_AUTO_CONTEXT=0
unset zle_bracketed_paste
[[ "\${PWD:t}" == zsh-init ]] && eval "$("\${YEN_RESOURCES_DIR:h}/bin/yen" init zsh)"
${sessionsRcFragment(p.se)}_yen_au_say() {
  local h; h=$(print -rn -- "$_yen_se_nonce" | /usr/bin/shasum -a 256)
  print -r -- "$1 $sysparams[pid] \${h%% *}" >> "${p.au}/out/say.txt"
  print -r -- "YEN-AU-$1-\${h[1,8]}"
}
_yen_au_first() {
  precmd_functions=(\${precmd_functions:#_yen_au_first})
  local label="\${PWD:t}"
  if [[ "$label" == zsh-* ]]; then . "${p.au}/bin/shell-facts.sh"; _au_facts; fi
  ${runJob(p, "$label")}
}
typeset -ga precmd_functions
precmd_functions+=(_yen_au_first)
`;

// ---- the programs of the shell run ----

/**
 * Ask the terminal for each `<rows>x<columns>` with `CSI 8 t` and print the
 * size the pane's terminal has within three seconds.
 */
export const RESIZE_PL = String.raw`use strict; use warnings; use Time::HiRes qw(time sleep); $| = 1;
open(my $t, "+<", "/dev/tty") or die "no tty\n";
sub size { my $w = "\0" x 8; ioctl($t, 0x40087468, $w) or return "none"; return join "x", unpack("S2", $w); }
my $n = 0;
print "start=", size(), "\n";
for my $want (@ARGV) {
  my ($r, $c) = split /x/, $want;
  syswrite($t, "\e[8;" . $r . ";" . $c . "t");
  my $end = time + 3;
  sleep 0.05 while size() ne $want && time < $end;
  sleep 0.1;
  printf "size_%d=%s|%s\n", ++$n, $want, size();
}
print "sizes=$n\n";`;

/** The window sizes, inside the 96 columns and 36 rows of a guest window and over the 40 by 10 the engine raises to. */
export const SIZES = Array.from(
	{ length: 12 },
	(_, i) => `${20 + ((i * 5) % 14)}x${60 + ((i * 7) % 33)}`,
);

export const resizeJob = (p: Places, out: string, sizes = SIZES) =>
	`/usr/bin/perl "${p.au}/bin/resize.pl" ${sizes.join(" ")} > "${p.au}/out/${out}.new" && mv "${p.au}/out/${out}.new" "${p.au}/out/${out}.txt"
`;

/** Fill the pane with output until the run writes the stop file. */
export const loadJob = (
	p: Places,
) => `/usr/bin/perl "${p.au}/bin/load.pl" "${p.au}/out/load-points.txt" &
load=$!
while [ ! -e "${p.au}/stop" ]; do sleep 1; done
kill "$load"
`;

/** One `yen ide` command of the project folder; none of them starts a developer tool in the candidate. */
export interface IdeCommand {
	id: string;
	args: string;
}
export const IDE_COMMANDS: IdeCommand[] = [
	{ id: "detect", args: "detect --format env" },
	{ id: "env-status", args: "env status" },
	{ id: "env-load-untrusted", args: "env load" },
	{ id: "env-trust", args: "env trust" },
	{ id: "env-list", args: "env list" },
	{ id: "env-load-trusted", args: "env load" },
	{ id: "env-untrust", args: "env untrust" },
	{ id: "workflow-list", args: "workflow list" },
	{ id: "lsp-status", args: "lsp status" },
	{ id: "ast-status", args: "ast status" },
	{ id: "history-add", args: "history add make" },
	{ id: "history-list", args: "history list" },
	{ id: "explain", args: "explain" },
	{ id: "gate-denied", args: "gate -- git reset --hard" },
	{ id: "gate-allowed", args: "gate -- ls" },
];

/**
 * Run the `ide` commands of the bundled CLI in the pane, inside a small node
 * project, then ask `pane cwd` for its report with and without the pane's
 * identifier; a dry run prints the report and sends nothing. `python3`, `git` and `swift` are programs of the run that write
 * their name and fail as the system's shims do on a Mac with no developer
 * tools, so no command can open the install dialog.
 */
export const ideJob = (
	p: Places,
) => `cd "${p.au}/proj" && project=$(pwd -P) || exit 1
PATH="${p.au}/stub:$PATH"; export PATH
out="${p.au}/out/ide"; : > "$out.new"
run() {
  id=$1; shift
  : > "${p.au}/out/shims.txt"
  rc=0; perl -e 'alarm 25; exec @ARGV' "${p.app}/Contents/Resources/bin/yen" ide "$@" < /dev/null > "$out-$id.out" 2> "$out-$id.err" || rc=$?
  digest=$(cat "$out-$id.out" "$out-$id.err" | sed -E -e "s|$project|PROJECT|g" -e "s|$HOME|HOME|g" -e 's/[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9:]{8}Z/TIME/g' | shasum -a 256 | cut -d' ' -f1)
  loaded=$(grep -c "^export YEN_AU_VALUE='1'$" "$out-$id.out" || true)
  echo "ide_$id=$rc|$digest|$loaded|$(wc -l < "${p.au}/out/shims.txt" | tr -d ' ')" >> "$out.new"
}
${IDE_COMMANDS.map((c) => `run ${c.id} ${c.args}`).join("\n")}
report() {
  key=$1; shift
  rc=0; "$@" "${p.app}/Contents/Resources/bin/yen" pane cwd "$project" --dry-run > "$out-pane.out" 2> /dev/null < /dev/null || rc=$?
  echo "pane_$key=$rc|$(grep -cF '"surface_id":"'"$YEN_SURFACE_ID"'"' "$out-pane.out" || true)" >> "$out.new"
}
report inside env
report outside env -u YEN_SURFACE_ID
mv "$out.new" "$out.txt"
`;

/**
 * Attach to a session through `yen sessions attach --host`, talk to its shell
 * and cut the connection `cuts` times. zmx clears the screen when it attaches,
 * and text sent before that would be flushed. The shell's answer holds the
 * digest of a value that only that shell has. `serving.sh` names the program that
 * serves the connection. With the fate `end` the session ends right after the
 * cut, so the reconnect finds none. Arguments: CLI, session, output, cuts,
 * folder, fate.
 */
export const ATTACH_EXP = String.raw`set timeout 40
lassign $argv yen id out cuts au fate
set f [open "$out.new" w]
set name [file tail $out]
# exec raises an error when a program fails or writes to its error stream.
proc helper {args} {
  if {[catch { exec {*}$args 2> /dev/null } r]} { return failed }
  return $r
}
proc say {tag} {
  send -- "_yen_au_say $tag\r"
  expect {
    -re "YEN-AU-$tag-(\[0-9a-f\]{8})" { return $expect_out(1,string) }
    timeout { return timeout }
    eof { return ended }
  }
}
# With one braced line as its argument, expect reads a single pattern.
proc ready {} { expect -ex "\033\[2J" {} timeout {} eof {}; sleep 1 }
set failed [catch {
  spawn -noecho $yen sessions attach --host yen-loop $id
  set alive 1
  ready
  for {set i 0} {$i <= $cuts} {incr i} {
    if {$i > 0} {
      puts $f "cut_$i=[helper /bin/sh $au/bin/cut.sh]"
      if {$fate eq "end"} { puts $f "kill_$i=[expr {[helper $yen sessions kill $id] eq "failed" ? "failed" : "done"}]" }
      expect "reconnecting" {} timeout {} eof {}
      ready
    }
    if {[catch {say $name$i} r]} { set r ended }
    puts $f "say_$i=$r"
    puts $f "serve_$i=[helper /bin/sh $au/bin/serving.sh $id]"
    if {$r eq "ended"} { set alive 0; break }
  }
  set stuck 0
  if {$alive} { send -- "\x1c"; expect eof {} timeout { set stuck 1 } }
  puts $f "exit=[expr {$stuck ? "stuck" : [lindex [wait] 3]}]"
} why]
if {$failed} { puts $f "error=[string map {"\n" " "} $why]" }
close $f
file rename -force "$out.new" "$out.txt"
`;

/** End the connections of the recorded loopback server, never the server, and print how many. */
export const cutSh = (p: Places) => `s=$(cat "${p.ssh}/pid"); n=0
for c in $(pgrep -P "$s"); do kill "$c" && n=$((n + 1)); done
echo "$n"
`;

/** Print `<where>|<sha256>` of the zmx that attaches the session below the recorded server. */
export const SERVING_PL = String.raw`use strict; use warnings;
my ($id, $server, $peer, $app, $state) = @ARGV; my (%pp, %a);
open(my $p, "-|", "/bin/ps", "-axww", "-o", "pid=,ppid=,args=") or die "no ps\n";
while (<$p>) { next unless /^\s*(\d+)\s+(\d+)\s+(.*)$/; $pp{$1} = $2; $a{$1} = $3; }
for my $pid (sort keys %a) {
  next unless $a{$pid} =~ m{^(/\S*/zmx(?:-[0-9a-f]{16})?) attach \Q$id\E$}; my $file = $1;
  my ($q, $under) = ($pp{$pid}, 0);
  for (1 .. 12) { last unless defined $q && $q > 1; if ($q == $server) { $under = 1; last; } $q = $pp{$q}; }
  next unless $under;
  my $where = index($file, "$peer/") == 0 ? "peer" : index($file, "$app/") == 0 ? "installed" : index($file, "$state/") == 0 ? "state" : "other";
  open(my $s, "-|", "/usr/bin/shasum", "-a", "256", $file) or die; my ($d) = split / /, <$s>;
  print "$where|$d\n"; exit;
}
print "none|none\n";`;
export const servingSh = (p: Places) =>
	`/usr/bin/perl "${p.au}/bin/serving.pl" "$1" "$(cat "${p.ssh}/pid")" "${p.peer}" "${p.app}" "$HOME/${ZMX_STATE}"
`;

export const CUTS = 5;
export const NO_SESSION = "00000000-0000-4000-8000-000000000252";

/** The attaches of the remote case: through the peer copy with cuts, with no `YEN_REMOTE_APP`, to a session that ends during a cut, and to one that does not exist. */
export const attachJob = (
	p: Places,
) => `export YEN_SSH_RETRY_MAX_DELAY=1 TERM=xterm-256color
id=$(cat "${p.au}/served.txt"); yen="${p.app}/Contents/Resources/bin/yen"
# An assignment before a function call can outlive the call in sh.
attach() {
  unset YEN_REMOTE_APP; if [ -n "$4" ]; then YEN_REMOTE_APP=$4; export YEN_REMOTE_APP; fi
  /usr/bin/expect -f "${p.au}/bin/attach.exp" "$yen" "$1" "${p.au}/out/$2" "$3" "${p.au}" "$5"
}
attach "$id" attach-peer ${CUTS} "${p.peer}" keep
attach "$id" attach-direct 0 "" keep
attach "$(cat "${p.au}/doomed.txt")" attach-ended 1 "${p.peer}" end
attach ${NO_SESSION} attach-gone 1 "${p.peer}" keep
`;

/**
 * Read a unified log (`log show --style syslog`) and print who asked macOS to
 * install the developer tools: `asked_<n>=<program>|<parent PID>|<parent>`, as
 * `libxcselect` logs each request of a shim. macOS hides the parent's path, so
 * its name comes from its own first log line after the given start, or is
 * `unknown`.
 */
export const ASKED_PL = String.raw`use strict; use warnings; my $n = 0; my ($start, $log) = @ARGV; $log //= "/usr/bin/log"; my %name;
sub parent_of {
  my ($pid) = @_; return "unknown" unless defined $start;
  return $name{$pid} if exists $name{$pid};
  my $found = "unknown";
  if (open(my $l, "-|", $log, "show", "--style", "syslog", "--info", "--debug", "--start", $start, "--predicate", "processID == $pid")) {
    while (<$l>) { if (/\s([\w.+-]+)\[$pid\]: /) { $found = $1; last; } }
    close $l;
  }
  return $name{$pid} = $found;
}
while (<STDIN>) {
  next unless /\s([\w.+-]+)\[\d+\]: \(libxcselect\.dylib\).*installation request from .*\(parent PID (\d+)\)/;
  my ($who, $pid) = ($1, $2);
  printf "asked_%d=%s|%d|%s\n", ++$n, $who, $pid, parent_of($pid);
}
print "asked_count=$n\n";`;

// ---- the programs of the script run ----

/** The lines a reader must get: numbered, so a lost or moved line changes the digest. */
export const INPUT_LINES = 2000;
export const INPUT_CHUNKS = 20;
export const inputText = (skip?: number): string =>
	Array.from({ length: INPUT_LINES }, (_, i) => i)
		.filter((i) => Math.floor(i / (INPUT_LINES / INPUT_CHUNKS)) !== skip)
		.map((i) => `${String(i).padStart(5, "0")} the quick brown fox ${i * 7}\n`)
		.join("");

/** Read lines from the raw terminal until `END` or 30 quiet seconds; print their count and digest. */
export const READER_PL = String.raw`use strict; use warnings; use Digest::SHA qw(sha256_hex);
my ($b, $ended) = ("", "quiet");
while (1) {
  my $r = ""; vec($r, 0, 1) = 1;
  last unless select($r, undef, undef, 30) > 0;
  last unless sysread(STDIN, $b, 65536, length $b);
  if ($b =~ s/END\r\z//) { $ended = "end"; last; }
}
$b =~ tr/\r/\n/;
print "lines=", ($b =~ tr/\n//), "\nsha256=", sha256_hex($b), "\nended=$ended\n";`;

/** A pane that reads: raw, so the terminal keeps every byte until the program takes it. */
export const readerJob = (p: Places, label: string) =>
	`stty raw -echo; : > "${p.au}/out/${label}.ready"
/usr/bin/perl "${p.au}/bin/reader.pl" > "${p.au}/out/${label}.new"
stty sane; mv "${p.au}/out/${label}.new" "${p.au}/out/${label}.txt"
`;

/** Every script names each command, class and property by its four-character codes, as `YEN.sdef` states them. */
const tell = (p: Places, body: string) => `with timeout of 12 seconds
tell application "${p.app}"
${body}
end tell
end timeout`;

const FIND_TAB = `repeat with w in (every «class Gwnd»)
repeat with t in (every «class Gtab» of w)
repeat with s in (every «class Gtrm» of t)
if (id of s) is wanted then set found to {contents of w, contents of t}
end repeat
end repeat
end repeat`;

/** Short scripts with arguments; each prints one value. `kind`, `folder` and `path` are AppleScript's own names and cannot be set. */
export const appleScripts = (p: Places): Record<string, string> => ({
	count: `on run argv
${tell(p, "return (count (every «class Gwnd»)) as text")}
end run`,
	open: `on run argv
set {paneKind, workFolder, wanted} to argv
${tell(
	p,
	`set conf to {«class GScD»:workFolder}
if paneKind is "split" then return id of («event GhstSplt» («class Gtrm» id wanted) given «class GSpd»:«constant GSpDGSrt», «class GSpS»:conf)
if paneKind is "window" then return id of «class Gtrm» 1 of («event GhstNWin» given «class GNwS»:conf)
set found to missing value
${FIND_TAB}
return id of «class Gtrm» 1 of («event GhstNTab» given «class GNtW»:(item 1 of found), «class GNtS»:conf)`,
)}
end run`,
	close: `on run argv
set {paneKind, wanted} to argv
${tell(
	p,
	`if paneKind is "split" then
«event GhstClos» («class Gtrm» id wanted)
else
set found to missing value
${FIND_TAB}
if paneKind is "tab" then
«event GhstClTb» (item 2 of found)
else
«event GhstClWn» (item 1 of found)
end if
end if
return "closed"`,
)}
end run`,
	act: `on run argv
set {act, wanted} to argv
${tell(p, "return («event GhstPfAc» act given «class GonT»:(«class Gtrm» id wanted)) as text")}
end run`,
	name: `on run argv
set {newName, wanted} to argv
${tell(
	p,
	`set found to missing value
${FIND_TAB}
set «class GTno» of (item 2 of found) to newName
return «class GTno» of (item 2 of found)`,
)}
end run`,
	state: `on run argv
set out to ""
${tell(
	p,
	`repeat with w in (every «class Gwnd»)
set out to out & "window" & linefeed
repeat with t in (every «class Gtab» of w)
set out to out & "tab|" & («class GTno» of t) & "|" & («class GTsl» of t) & "|"
repeat with s in (every «class Gtrm» of t)
set out to out & (id of s) & " "
end repeat
set out to out & linefeed
end repeat
end repeat`,
)}
return out
end run`,
	input: `on run argv
set {chunkFile, wanted} to argv
set chunk to read (POSIX file chunkFile) as «class utf8»
${tell(p, "«event GhstInTx» chunk given «class GItT»:(«class Gtrm» id wanted)")}
return "sent"
end run`,
	quit: `on run argv
${tell(p, "«event aevtquit»")}
end run`,
	events: eventsScript(p),
});

/** One step of the event script: its key and the value it puts into `v`, or the error it raises. */
const EVENT_STEPS: [string, string][] = [
	["windows", "set v to (count (every «class Gwnd»))"],
	[
		"new-window",
		`set had to count (every «class Gwnd»)
set w to «event GhstNWin» given «class GNwS»:{«class GScD»:workFolder & "win"}
set v to (count (every «class Gwnd»)) - had`,
	],
	[
		"new-tab",
		`set t to «event GhstNTab» given «class GNtW»:w, «class GNtS»:{«class GScD»:workFolder & "tab"}
set v to count (every «class Gtab» of w)`,
	],
	["selected-tab", "set v to (id of «class GWsT» of w) is (id of t)"],
	[
		"split",
		`set s to «class Gtrm» 1 of t
set s1 to id of s
«event GhstSplt» s given «class GSpd»:«constant GSpDGSrt»
«event GhstSplt» s given «class GSpd»:«constant GSpDGSlf»
«event GhstSplt» s given «class GSpd»:«constant GSpDGSdn»
set last_ to id of («event GhstSplt» s given «class GSpd»:«constant GSpDGSup»)
set v to count (every «class Gtrm» of t)`,
	],
	[
		"name-override",
		`set «class GTno» of («class Gtrm» id s1) to "au-name"
set v to «class GTno» of («class Gtrm» id s1)`,
	],
	[
		"folder",
		`repeat 40 times
if («class Gwdr» of («class Gtrm» id s1)) is (workFolder & "tab") then exit repeat
delay 0.25
end repeat
set v to («class Gwdr» of («class Gtrm» id s1)) is (workFolder & "tab")`,
	],
	[
		"select-tab",
		`«event GhstSlTb» («class Gtab» 1 of w)
set v to (id of «class GWsT» of w) is (id of «class Gtab» 1 of w)`,
	],
	[
		"focus",
		`«event GhstFcus» («class Gtrm» id last_)
«event GhstFcus» («class Gtrm» id s1)
delay 0.5
set v to (id of «class GTfT» of t) is s1`,
	],
	[
		"action-allowed",
		'set v to «event GhstPfAc» "equalize_splits" given «class GonT»:(«class Gtrm» id s1)',
	],
	[
		"action-blocked",
		'set v to «event GhstPfAc» "show-config" given «class GonT»:(«class Gtrm» id s1)',
	],
	[
		"action-unlisted",
		'set v to «event GhstPfAc» "text:x" given «class GonT»:(«class Gtrm» id s1)',
	],
	[
		"configuration",
		`set c to «event GhstNSCf» given «class GScS»:{«class GScF»:14.0}
set v to («class GScF» of c) as integer`,
	],
	[
		"key-refused",
		'set v to «event GhstSKey» "no-such-key" given «class GKeT»:(«class Gtrm» id s1)',
	],
	[
		"button-refused",
		'set v to «event GhstSMBt» «constant GMBtGMlf» given «class GMbM»:"no-such-modifier", «class GMbT»:(«class Gtrm» id s1)',
	],
	[
		"position-refused",
		'set v to «event GhstSMPs» given «class GMpX»:1.0, «class GMpY»:1.0, «class GMpM»:"no-such-modifier", «class GMpT»:(«class Gtrm» id s1)',
	],
	[
		"scroll-refused",
		"set v to «event GhstSMSc» given «class GMsX»:1.0, «class GMsT»:(«class Gtrm» id s1)",
	],
	["no-terminal", `set v to «class Gwdr» of («class Gtrm» id "${NO_SESSION}")`],
	[
		"close",
		`«event GhstClos» («class Gtrm» id last_)
set v to count (every «class Gtrm» of t)`,
	],
	[
		"close-tab",
		`«event GhstClTb» t
delay 0.5
set v to count (every «class Gtab» of w)`,
	],
	[
		"activate",
		`«event GhstAcWn» w
delay 1
set active to «class pisf» of it
set v to "done"`,
	],
	[
		"close-window",
		`set had to count (every «class Gwnd»)
«event GhstClWn» w
delay 0.5
set v to had - (count (every «class Gwnd»))`,
	],
];
export const EVENT_IDS = EVENT_STEPS.map(([id]) => id);

/** The words of YEN's own error texts, so a refusal is told from any other error. */
const ERROR_WORDS: [string, string][] = [
	["not allowlisted in YEN", "not-allowlisted"],
	["disabled by the macos-applescript", "disabled"],
	["Unknown key name", "unknown-key"],
	["Unknown modifier", "unknown-modifier"],
	["Missing y scroll", "missing-delta"],
];

/** Every command of the dictionary once, each in its own `try`, so one error stops nothing. */
function eventsScript(p: Places): string {
	const steps = EVENT_STEPS.map(
		([id, body]) => `try
${body}
set out to out & "${id}=" & (v as text) & linefeed
on error m number n
set out to out & "${id}=error " & n & " " & my wordOf(m) & linefeed
end try`,
	);
	return `on wordOf(m)
${ERROR_WORDS.map(([text, word]) => `if m contains "${text}" then return "${word}"`).join("\n")}
return "other"
end wordOf
on run argv
set workFolder to "${p.se}/work/"
set out to ""
set active to "unknown"
${tell(p, steps.join("\n"))}
return out & "active=" & (active as text)
end run`;
}

/** The functions each script job starts with; `blocked` ends the job when macOS does not let the pane reach the app. */
export const scriptHead = (
	p: Places,
	label: string,
) => `A="${p.au}"; S="${p.se}"
out="$A/out/${label}"; : > "$out.new"
put() { echo "$1=$2" >> "$out.new"; }
ask() {
  n=$1; shift
  perl -e 'alarm 60; exec @ARGV' /usr/bin/osascript "$A/as/$n.applescript" "$@" 2> "$out.err" < /dev/null && return 0
  code=$(sed -n 's/.*(\\(-[0-9]*\\))$/\\1/p' "$out.err" | tail -1); put "failed_$n" "\${code:-none}"
  return 1
}
finish() { mv "$out.new" "$out.txt"; exit 0; }
need() { [ -n "$2" ] || { put stopped "no pane for $1"; finish; }; }
reach=$(ask count) || { put reach "blocked"; finish; }
put reach yes
shell_of() {
  for d in "$S"/p/*; do
    if [ -f "$d/set.txt" ] && grep -qx "pwd=$S/work/$1" "$d/info.txt" && kill -0 "\${d##*/}" 2> /dev/null; then echo "\${d##*/}"; return; fi
  done
}
wait_shell() { i=0; while [ -z "$(shell_of "$1")" ] && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done; shell_of "$1"; }
digest_of() {
  a="$S/p/$1/answers.txt"; n=$(wc -l < "$a" 2> /dev/null || echo 0)
  kill -USR1 "$1" 2> /dev/null || { echo gone; return; }
  i=0; while [ "$(wc -l < "$a" 2> /dev/null || echo 0)" -le "$n" ] && [ $i -lt 50 ]; do sleep 0.1; i=$((i+1)); done
  tail -1 "$a" | cut -d' ' -f1
}
state() { ask state | awk -v k="$1" '/^window/ { w++ } /^tab/ { printf "%s_%d=%d|%s\\n", k, ++n, w, $0 } END { printf "%s_count=%d\\n", k, n }' >> "$out.new"; }
`;

export const eventsJob = (p: Places, label: string) =>
	`${scriptHead(p, label)}ask events | sed 's/^/event_/' >> "$out.new"
finish
`;

/** Whether the app runs. A pane's job is below the app, and `pgrep` leaves out its own ancestors. */
export const appRuns = (p: Pick<Places, "app">) =>
	`app_runs() { ps -axww -o comm= | grep -qxF "${p.app}/Contents/MacOS/yen"; }`;

/** The panes of the undo case: how each closes, and whether undo comes in time. */
export const UNDO_PANES = {
	pane: { kind: "split", undo: "in-time" },
	tab: { kind: "tab", undo: "in-time" },
	window: { kind: "window", undo: "in-time" },
	late: { kind: "split", undo: "late" },
	quit: { kind: "split", undo: "never" },
} as const;
export type UndoPane = keyof typeof UNDO_PANES;
/** `undo-timeout` is 5 s by default, and YEN ends a closed pane's session 2 s later (`PersistentSessions.closeGrace`). */
export const UNDO_SECONDS = 5;
export const CLOSE_GRACE_SECONDS = 2;
const PAST = UNDO_SECONDS + CLOSE_GRACE_SECONDS + 3;

/**
 * Close a split, a tab and a window and undo each within the undo time, close
 * one split and undo too late, then close the last one and quit at once. A
 * `gap_` marker holds the seconds from a close to the end of its undo. The
 * shells are asked for their nonce digest before and after.
 */
export function undoJob(p: Places): string {
	const names = Object.keys(UNDO_PANES) as UndoPane[];
	const inTime = names.filter((n) => UNDO_PANES[n].undo === "in-time");
	const look = (when: string, list: UndoPane[]) =>
		list
			.map(
				(n) =>
					`put ${when}_${n} "$pid_${n}|$(digest_of "$pid_${n}")|$([ -S "$Z/$id_${n}" ] && echo socket || echo absent)"`,
			)
			.join("\n");
	return `${scriptHead(p, "undo")}Z="$HOME/${ZMX_STATE}"; me=$YEN_SURFACE_ID
${appRuns(p)}
now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }
since() { perl -MTime::HiRes=time -e 'printf "%.2f", time - $ARGV[0]' "$1"; }
${names
	.map(
		(
			n,
		) => `id_${n}=$(ask open ${UNDO_PANES[n].kind} "$S/work/u-${n}" "$me"); need ${n} "$id_${n}"
pid_${n}=$(wait_shell u-${n}); need ${n} "$pid_${n}"
put id_${n} "$id_${n}"`,
	)
	.join("\n")}
put id_me "$me"
put named "$(ask name au-tab "$id_window")"
sleep ${PAST}
state created
put undo_idle "$(ask act undo "$me")"; sleep 1
${look("before", names)}
state opened
${inTime
	.map(
		(
			n,
		) => `put close_${n} "$(ask close ${UNDO_PANES[n].kind} "$id_${n}")"; t=$(now)
put undo_${n} "$(ask act undo "$me")"; put gap_${n} "$(since "$t")"; sleep 1`,
	)
	.join("\n")}
sleep ${PAST}
${look("after", inTime)}
state undone
put close_late "$(ask close split "$id_late")"; sleep ${PAST}
put undo_late "$(ask act undo "$me")"; sleep 1
put undo_again "$(ask act undo "$me")"; sleep 1
put renamed "$(ask name au-tab "$id_window")"
${look("after", ["late"])}
state saved
put close_quit "$(ask close split "$id_quit")"
ask quit || true
i=0; while app_runs && [ $i -lt 60 ]; do sleep 0.5; i=$((i+1)); done
put app_after_quit "$(app_runs && echo alive || echo gone)"
sleep 3
${look("quit", ["quit", ...inTime])}
finish
`;
}

/** Read the windows from a pane that the relaunched app opened itself. */
export const stateJob = (p: Places, label: string) =>
	`${scriptHead(p, label)}state seen
finish
`;

/** Send the numbered lines to one reader whole and to the other without one chunk, while another pane prints. */
export const inputJob = (p: Places) => `${scriptHead(p, "input")}
for r in read-all read-cut; do
  id=$(ask open window "$S/work/$r" "$YEN_SURFACE_ID"); need "$r" "$id"
  i=0; while [ ! -e "$A/out/$r.ready" ] && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
  c=0; sent=0
  while [ $c -lt ${INPUT_CHUNKS} ]; do
    if [ "$r" = read-all ] || [ $c -ne 7 ]; then ask input "$A/input/$c.txt" "$id" > /dev/null && sent=$((sent+1)); fi
    c=$((c+1))
  done
  ask input "$A/input/end.txt" "$id" > /dev/null
  put "sent_$r" "$sent"
  i=0; while [ ! -e "$A/out/$r.txt" ] && [ $i -lt 160 ]; do sleep 0.25; i=$((i+1)); done
  sed "s/^/$r./" "$A/out/$r.txt" >> "$out.new"
done
finish
`;
