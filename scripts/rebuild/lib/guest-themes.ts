// The live half of the bundled theme set (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest, the `117-theme-set.ts` paragraph): the candidate loads every theme it ships, not only ships it.
// One clone per run and a verify copy (com.yenchat.yenverify) pushed as in
// 104-guest-pane-contracts.ts, persistent sessions off, one launch, and one
// pane opened through LaunchServices in its own folder, whose `.zshrc` feeds
// the folder's lines to the line editor (`zle-line-init`).
//
// The pane runs one Perl program (`SWEEP_PL`). For each item it writes the
// managed config with the item's `theme` line and a sentinel palette entry
// (`palette = 255=`) that is new for every item, runs the bundle's
// `yen reload`, asks the terminal for palette 255 until the sentinel comes
// back, and then asks OSC 11, OSC 10 and OSC 4 for indexes 0 to 15. A DA1
// query ends each question, so a reply is read until DA1 answers or 3 s pass,
// and a silent terminal ends the item with `none`. The expected colors come
// from the theme file as the copy ships it; a key the file does not set takes
// the value of the reference item, a config with no `theme` line.
//
// No key, mouse or clipboard event is sent, no dialog is answered, and the
// copy ends by SIGTERM to its recorded pid.

import { createHash } from "node:crypto";
import { RUN_DIR } from "./guest-run";

export const TH_DIR = `${RUN_DIR}/th`;
export const TH_APP = `${TH_DIR}/apps/YENVerify.app`;
export const TH_DOMAIN = "com.yenchat.yenverify";
export const TH_RECORDS = "rebuild/guest/themes";
export const TH_THEMES = `${TH_APP}/Contents/Resources/yen/themes`;
const CONFIG = `$HOME/Library/Application Support/${TH_DOMAIN}/config.yen`;
const USER_THEMES = "$HOME/.config/yen/themes";
const SESSIONS_KEY = "com.yenchat.yen.persistentSessions";
const TOKEN_KEY = "com.yenchat.yen.showTokenUsage";

export const TH_RUNS: Record<string, { control: boolean }> = {
	"th-candidate": { control: false },
	"th-control": { control: true },
};

/** The engine's name of the renamed theme and the name the bundle ships it under (`_docs/02-design-system.md` → Bundling). */
export const RENAMED = {
	engine: "Ghostty Default Style Dark",
	shipped: "YEN Default Style Dark",
};
/** The `light:,dark:` pair; the control swaps its sides. */
export const PAIR = {
	light: "Builtin Tango Light",
	dark: "Builtin Tango Dark",
};
/** The theme whose fact the control's unbundled name replaces, and that name. */
export const MISSING_FOR = "Builtin Dark";
export const MISSING = "YEN Unbundled Theme 5d2e";
/** The theme the control shadows with a user theme of one changed byte. */
export const OVERRIDE = "Builtin Light";
/** The theme whose bytes the control saves as a user theme with the engine's renamed name. */
export const RENAMED_USER_SOURCE = "Builtin Tango Light";

/** The base config of every item: new windows, no restore, no close question. */
export const BASE_LINES = [
	"macos-dock-drop-behavior = new-window",
	"window-save-state = never",
	"confirm-close-surface = false",
];

/** The keys of a reply, in record order: OSC 11, OSC 10, then OSC 4 for 0 to 15. */
export const COLOR_KEYS = [
	"bg",
	"fg",
	...Array.from({ length: 16 }, (_, i) => `p${i}`),
];

/** The special items each run records, in order; `ref` is the reference and judges nothing. */
export const SPECIALS = ["renamed", "ref", "pair", "missing", "override"];
/** The facts each run judges besides the sweep; the control must fail each for its own reason. */
export const SPECIAL_FACTS = ["renamed", "pair", "missing", "override"];

/** The `theme =` value the sweep writes for a theme name: a name with a comma, an equal sign or a colon goes on both sides of a pair, the only form the engine reads it in (`value_of` in `SWEEP_PL`). */
export function themeValue(name: string): string {
	return /[,=:]/.test(name) ? `light:${name},dark:${name}` : name;
}

/** The record key of a bundled theme: the first 16 hex digits of the SHA-256 of its composed (NFC) name. */
export function nameKey(name: string): string {
	return `t.${createHash("sha256").update(name.normalize("NFC")).digest("hex").slice(0, 16)}`;
}

const P = TH_DIR;

// ---- the files ----

/**
 * `.zshrc`: a precmd that installs the feeder ahead of any other
 * `zle-line-init` before each prompt; the feeder accepts the folder's next
 * line. Copied from the pane contracts, without their markers.
 */
export const ZSHRC = `_th_label=\${PWD:t}
_th_n=0
_th_feed() {
  (( $+widgets[_th_prior_init] )) && zle _th_prior_init
  local line
  _th_n=$(( _th_n + 1 ))
  line=$(sed -n "\${_th_n}p" "${P}/job/$_th_label.lines")
  if [[ -n "$line" ]]; then BUFFER=$line; zle .accept-line; fi
}
_th_precmd() {
  [[ -f "${P}/job/$_th_label.lines" ]] || return 0
  if [[ "\${widgets[zle-line-init]}" != "user:_th_feed" ]]; then
    (( $+widgets[zle-line-init] )) && zle -A zle-line-init _th_prior_init
    zle -N zle-line-init _th_feed
  fi
}
typeset -ga precmd_functions
precmd_functions+=(_th_precmd)
`;

const perlList = (xs: readonly string[]) =>
	xs.map((x) => `"${x.replace(/[\\"$@]/g, (c) => `\\${c}`)}"`).join(", ");

/**
 * The sweep. Arguments: the mode (`contract` or `control`), the items file,
 * the managed config, the bundled themes folder, the user themes folder, the
 * bundle's `yen`. Each item appends one `<key>=<fields>` line:
 * `n|reload exit|reload said yes/no|sentinel|reply|expect|alt|holds`, with
 * `=` for an expect equal to the reply and `-` for no alt.
 */
export const SWEEP_PL = String.raw`use strict;
use warnings;
use IO::Select;
use Time::HiRes qw(time sleep);
use Digest::SHA qw(sha256_hex);
use Unicode::Normalize qw(NFC);
use Encode qw(decode encode);

my ($mode, $out, $config, $dir, $userdir, $yen) = @ARGV;
my @base = (${perlList(BASE_LINES)});
my @keys = ("bg", "fg", map { "p$_" } 0 .. 15);
my $full = "\e]11;?\a\e]10;?\a" . join("", map { "\e]4;$_;?\a" } 0 .. 15);
open(my $o, ">>", $out) or die "stopped=no-items-file\n";
select((select($o), $| = 1)[0]);
open(my $t, "+<", "/dev/tty") or do { print $o "sweep.stop=no-tty\n"; exit 1 };
my $saved = qx(stty -g < /dev/tty);
chomp $saved;
system("stty raw -echo < /dev/tty") == 0 or do { print $o "sweep.stop=no-raw-mode\n"; exit 1 };
my $sel = IO::Select->new($t);
my $n = 0;
my $misses = 0;

sub scale {
  my ($h) = @_;
  my $max = 16 ** length($h) - 1;
  return sprintf("%02x", int(hex($h) * 255 / $max + 0.5));
}

sub ask {
  my ($q) = @_;
  syswrite($t, $q . "\e[c");
  my $buf = "";
  my $end = time + 3;
  while (time < $end) {
    last unless $sel->can_read($end - time);
    my $got = sysread($t, my $c, 4096);
    last unless $got;
    $buf .= $c;
    last if $buf =~ /\e\[\?[0-9;]*c/;
  }
  my %r;
  while ($buf =~ /\e\](\d+);(?:(\d+);)?rgb:([0-9a-fA-F]+)\/([0-9a-fA-F]+)\/([0-9a-fA-F]+)(?:\a|\e\\)/g) {
    my $k = $1 == 4 ? "p" . ($2 // "") : $1 == 10 ? "fg" : $1 == 11 ? "bg" : "";
    $r{$k} = scale($3) . scale($4) . scale($5) if $k ne "";
  }
  return \%r;
}

sub colors {
  my $r = ask($full);
  return join(",", map { $r->{$_} // "none" } @keys);
}

sub parse {
  my ($path) = @_;
  my %e;
  open(my $f, "<", $path) or return {};
  while (my $l = <$f>) {
    $l =~ s/\r?\n\z//;
    next if $l =~ /^\s*(?:#|$)/;
    my ($k, $v) = $l =~ /^\s*([^=]+?)\s*=\s*(.*?)\s*$/ or next;
    if (($k eq "background" || $k eq "foreground") && $v =~ /^#?([0-9a-fA-F]{6})$/) {
      $e{$k eq "background" ? "bg" : "fg"} = lc $1;
    } elsif ($k eq "palette" && $v =~ /^(\d+)\s*=\s*#?([0-9a-fA-F]{6})$/ && $1 <= 15) {
      $e{"p$1"} = lc $2;
    }
  }
  close $f;
  return \%e;
}

my %ref;
sub expect_of {
  my ($e) = @_;
  return join(",", map { $e->{$_} // $ref{$_} // "none" } @keys);
}

sub write_config {
  my ($theme, $k) = @_;
  open(my $c, ">", "$config.tmp") or return 0;
  print $c "$_\n" for @base;
  print $c "theme = $theme\n" if defined $theme;
  printf $c "palette = 255=#%06x\n", $k;
  close $c or return 0;
  return rename("$config.tmp", $config);
}

sub reload {
  my $status = system("/bin/sh", "-c", '"$0" reload > "$1" 2>&1 < /dev/null', $yen, "$out.reload");
  my $rc = $status == -1 ? 255 : $status >> 8;
  my $said = "no";
  if (open(my $r, "<", "$out.reload")) { local $/; my $text = <$r> // ""; $said = "yes" if $text =~ /Configuration reloaded/; }
  return ($rc, $said);
}

sub sentinel {
  my ($k) = @_;
  my $want = sprintf("%06x", $k);
  my $end = time + 10;
  while (time < $end) {
    my $r = ask("\e]4;255;?\a");
    return "ok" if ($r->{p255} // "") eq $want;
    sleep 0.05;
  }
  return "timeout";
}

sub stop {
  my ($why) = @_;
  print $o "sweep.stop=$why\n";
  system("stty $saved < /dev/tty");
  exit 1;
}

sub emit {
  my ($key, $k, $rc, $said, $s, $reply, $expect, $alt) = @_;
  my $holds = ($s eq "ok" || $s eq "launch") && $rc eq "0" && $said eq "yes" && $reply eq $expect && $reply !~ /none/ ? "yes" : "no";
  my $x = $expect eq $reply ? "=" : $expect;
  print $o "$key=$k|$rc|$said|$s|$reply|$x|" . ($alt // "-") . "|$holds\n";
}

sub item {
  my ($key, $theme, $expect, $alt) = @_;
  $n++;
  write_config($theme, $n) or stop("config-write");
  my ($rc, $said) = reload();
  my $s = sentinel($n);
  $misses = $s eq "ok" ? 0 : $misses + 1;
  my $reply = colors();
  emit($key, $n, $rc, $said, $s, $reply, defined $expect ? $expect->() : $reply, defined $alt ? $alt->() : undef);
  stop("reload-not-applied") if $misses >= 3;
  return $reply;
}

sub composed { return encode("UTF-8", NFC(decode("UTF-8", $_[0]))); }
sub key_of { return "t." . substr(sha256_hex(composed($_[0])), 0, 16); }
# The engine reads a value with a comma, an equal sign or a colon as a
# light:,dark: pair (Config.zig Theme.parseCLI), so such a name loads only
# as the same name on both sides.
sub value_of { my $v = $_[0]; return $v =~ /[,=:]/ ? "light:$v,dark:$v" : $v; }

# The launch config names the engine's name of the renamed theme; the app's
# repair must point it at the shipped name before the engine reads it.
my $line = "";
if (open(my $c, "<", $config)) { while (<$c>) { $line = $1 if /^\s*theme\s*=\s*(.*?)\s*$/; } close $c; }
my $cfg = $line eq "${RENAMED.shipped}" ? "shipped" : $line eq "${RENAMED.engine}" ? "engine" : "other";
print $o "s.renamed.config=$cfg\n";
my $first = colors();
my %shipped = %{ parse("$dir/${RENAMED.shipped}") };
emit("s.renamed", 0, "0", "yes", "launch", $first, join(",", map { $shipped{$_} // "none" } @keys),
  -e "$userdir/${RENAMED.engine}" ? do { my %u = %{ parse("$userdir/${RENAMED.engine}") }; join(",", map { $u{$_} // "none" } @keys) } : undef);

# The reference: a config with no theme line gives the engine's own colors.
my @r = split(/,/, item("s.ref", undef, undef, undef));
@ref{@keys} = @r;
stop("reference-incomplete") if grep { $_ eq "none" } @r;

my $look = qx(defaults read -g AppleInterfaceStyle 2> /dev/null) =~ /Dark/ ? "dark" : "light";
print $o "s.appearance=$look\n";
my ($light, $dark) = ("${PAIR.light}", "${PAIR.dark}");
my ($first_side, $second_side) = $mode eq "control" ? ($dark, $light) : ($light, $dark);
my $side = $look eq "dark" ? $dark : $light;
my $other = $look eq "dark" ? $light : $dark;
item("s.pair", "light:$first_side,dark:$second_side", sub { expect_of(parse("$dir/$side")) }, sub { expect_of(parse("$dir/$other")) });
item("s.missing", $mode eq "control" ? "${MISSING}" : "${MISSING_FOR}", sub { expect_of(parse("$dir/${MISSING_FOR}")) }, sub { join(",", @r) });
item("s.override", "${OVERRIDE}", sub { expect_of(parse("$dir/${OVERRIDE}")) },
  -e "$userdir/${OVERRIDE}" ? sub { expect_of(parse("$userdir/${OVERRIDE}")) } : undef);

if ($mode eq "contract") {
  opendir(my $d, $dir) or stop("no-themes-folder");
  my @names = sort grep { !/^\./ && -f "$dir/$_" } readdir($d);
  closedir $d;
  for my $name (@names) {
    item(key_of($name), value_of(composed($name)), sub { expect_of(parse("$dir/$name")) }, undef);
  }
}
print $o "sweep.items=$n\n";
system("stty $saved < /dev/tty");
if (open(my $done, ">", "$out.done")) { close $done; }
exit 0;
`;

/** The lines the pane's shell runs, one prompt each. */
export function sweepLines(control: boolean): string[] {
	return [
		`perl "${P}/bin/sweep.pl" ${control ? "control" : "contract"} "${P}/out/items.txt" "${CONFIG}" "${TH_THEMES}" "${USER_THEMES}" "$YEN_BIN_DIR/yen" 2> "${P}/out/sweep.err"`,
		`: > "${P}/out/pane.done"`,
	];
}

/** Every file a run writes into its clone, by absolute path. */
export function filesOf(control: boolean): Record<string, string> {
	return {
		"$HOME/.zshrc": ZSHRC,
		[`${P}/bin/sweep.pl`]: SWEEP_PL,
		[`${P}/job/sweep.lines`]: sweepLines(control).join("\n"),
	};
}

// ---- the steps ----

const STOP = `stop() { echo "stopped=$1"; exit 1; }`;

/** Identify the clone: the names the record must never hold, and the system. */
export function identifyScript(): string {
	return `${STOP}
mkdir -p "${RUN_DIR}/out" || stop no-run-folder
echo "home=$HOME"
echo "user=$(id -un)"
echo "host=$(scutil --get LocalHostName 2>/dev/null || hostname -s)"
echo "hostname=$(hostname)"
echo "darwin_user=$(dirname "$(getconf DARWIN_USER_DIR)")"
echo "macos=$(sw_vers -productVersion)"
echo "build=$(sw_vers -buildVersion)"
echo "marker=th-identify"
`;
}

/** Write the files, check each program's syntax, and record that the clone holds no YEN state and no user theme. */
export function toolsScript(control: boolean): string {
	const writes = Object.entries(filesOf(control)).map(([path, text]) => {
		if (/^YEN_TH_FILE$/m.test(text)) throw new Error("unsafe file text");
		return `cat > "${path}" <<'YEN_TH_FILE' || stop file-write\n${text.replace(/\n$/, "")}\nYEN_TH_FILE`;
	});
	return `${STOP}
test ! -e "$HOME/.zshrc" || stop zshrc-present
if ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
if [ -e "$HOME/.config/yen" ]; then echo "user_config_before=present"; else echo "user_config_before=absent"; fi
mkdir -p "${P}/bin" "${P}/job" "${P}/out" "${P}/apps" "${P}/work/sweep" || stop mkdir
${writes.join("\n")}
/bin/zsh -n "$HOME/.zshrc" || stop zshrc-syntax
/bin/zsh -n "${P}/job/sweep.lines" || stop lines-syntax
perl -c "${P}/bin/sweep.pl" 2> /dev/null || stop sweep-syntax
echo "files=${writes.length}"
echo "marker=th-tools"
`;
}

/** Perl that prints the digest of `<name>\\t<sha256>\\n` over the folder's files in byte order. */
export const DIGEST_PL = String.raw`use Digest::SHA qw(sha256_hex);
opendir(my $d, $ARGV[0]) or exit 1;
my @n = sort grep { !/^\./ && -f "$ARGV[0]/$_" } readdir($d);
my $all = "";
for my $f (@n) {
  open(my $h, "<", "$ARGV[0]/$f") or exit 1;
  binmode $h;
  local $/;
  my $b = <$h>;
  $all .= "$f\t" . sha256_hex($b) . "\n";
}
print scalar(@n), " ", sha256_hex($all), "\n";`;

/** Unpack the verify copy, check its signature and identity, and digest its theme folder. */
/**
 * The engine's own theme list (`+list-themes --plain`, as
 * 20-baseline-capture.ts reads it): the count of its lines, the count that
 * come from the resources folder, and the digest of the resource names in
 * byte order, one per line. `out` holds the raw list.
 */
export function listScript(exe: string, out: string): string {
	return `perl -e 'alarm 60; exec @ARGV or exit 127' "${exe}" +list-themes --plain > "${out}/list.out" 2> "${out}/list.err" || stop list-themes
echo "list_count=$(grep -c '' "${out}/list.out")"
echo "list_resources=$(grep -c ' (resources)$' "${out}/list.out")"
echo "list_digest=$(sed -n 's/ (resources)$//p' "${out}/list.out" | LC_ALL=C sort | shasum -a 256 | cut -d' ' -f1)"`;
}

export function appScript(sha: string): string {
	if (!/^[0-9a-f]{64}$/.test(sha)) throw new Error("unsafe digest");
	return `${STOP}
cd "${RUN_DIR}" || stop no-run-folder
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}" || stop copy-digest
tar -xzf app.tgz -C "${P}/apps" || stop untar
codesign --verify --deep --strict "${TH_APP}" || stop signature
echo "verify_id=$(defaults read "${TH_APP}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${TH_APP}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${TH_APP}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${TH_APP}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
cat > "${P}/bin/digest.pl" <<'YEN_TH_FILE' || stop file-write
${DIGEST_PL}
YEN_TH_FILE
d=$(perl "${P}/bin/digest.pl" "${TH_THEMES}") || stop themes-digest
echo "themes_count=\${d% *}"
echo "themes_digest=\${d#* }"
${listScript(`${TH_APP}/Contents/MacOS/yenverify`, `${P}/out`)}
echo "marker=th-app"
`;
}

/** Perl that copies a theme file and changes the last hex digit of its background line, one byte. */
export const CHANGE_PL = String.raw`open(my $i, "<", $ARGV[0]) or exit 1;
local $/;
my $t = <$i>;
$t =~ s/^(background\s*=\s*#?[0-9a-fA-F]{5})([0-9a-fA-F])/$1 . ($2 eq "0" ? "1" : "0")/me or exit 1;
open(my $o, ">", $ARGV[1]) or exit 1;
print $o $t;`;

/**
 * The user themes. The contract has none. The control saves a copy of
 * `OVERRIDE` with one changed byte under its own name, and the bytes of
 * `RENAMED_USER_SOURCE` under the engine's name of the renamed theme, which
 * user themes win over (`_docs/02-design-system.md` → Runtime).
 */
export function userScript(control: boolean): string {
	const body = control
		? `mkdir -p "${USER_THEMES}" || stop mkdir
cp "${TH_THEMES}/${RENAMED_USER_SOURCE}" "${USER_THEMES}/${RENAMED.engine}" || stop copy-renamed
cat > "${P}/bin/change.pl" <<'YEN_TH_FILE' || stop file-write
${CHANGE_PL}
YEN_TH_FILE
perl "${P}/bin/change.pl" "${TH_THEMES}/${OVERRIDE}" "${USER_THEMES}/${OVERRIDE}" || stop change
echo "user_changed_bytes=$(cmp -l "${TH_THEMES}/${OVERRIDE}" "${USER_THEMES}/${OVERRIDE}" | wc -l | tr -d ' ')"
`
		: "";
	return `${STOP}
${body}echo "user_themes=$(ls "${USER_THEMES}" 2> /dev/null | wc -l | tr -d ' ')"
echo "marker=th-user"
`;
}

/** The engine CLI's `+validate-config` on the base config with one theme line; the control names a theme the bundle lacks. */
export function validateScript(control: boolean): string {
	const theme = control ? MISSING : MISSING_FOR;
	return `${STOP}
printf '%s\\n' ${[...BASE_LINES, `theme = ${theme}`].map((l) => `'${l}'`).join(" ")} > "${P}/out/validate.conf" || stop config-write
rc=0
perl -e 'alarm 60; exec @ARGV or exit 127' "${TH_APP}/Contents/MacOS/yenverify" +validate-config --config-file="${P}/out/validate.conf" > "${P}/out/validate.out" 2>&1 || rc=$?
echo "v.exit=$rc"
if grep -qF 'theme "${theme}" not found' "${P}/out/validate.out"; then echo "v.notfound=yes"; else echo "v.notfound=no"; fi
if [ -s "${P}/out/validate.out" ]; then echo "v.quiet=no"; else echo "v.quiet=yes"; fi
echo "marker=th-validate"
`;
}

/** The launch config: the base and the engine's name of the renamed theme, which the app's repair points at the shipped file. */
export function launchConfig(): string[] {
	return [...BASE_LINES, `theme = ${RENAMED.engine}`];
}

/** Write the launch config and preferences, then open the copy in the sweep folder and record its pid. */
export function launchScript(): string {
	return `${STOP}
if pgrep -x yenverify > /dev/null; then echo "app_before=yes"; stop app-running; fi
C="$HOME/Library/Application Support/${TH_DOMAIN}"
mkdir -p "$C" || stop mkdir
printf '%s\\n' ${launchConfig()
		.map((l) => `'${l}'`)
		.join(" ")} > "$C/config.yen" || stop config-write
defaults write ${TH_DOMAIN} SUEnableAutomaticChecks -bool false
defaults write ${TH_DOMAIN} ${SESSIONS_KEY} -bool false
defaults write ${TH_DOMAIN} ${TOKEN_KEY} -bool false
echo "sessions=$(defaults read ${TH_DOMAIN} ${SESSIONS_KEY})"
open -a "${TH_APP}" "${P}/work/sweep" || stop open
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x yenverify | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
test -n "$pid" || stop no-pid
echo "$pid" > "${P}/out/app-pid"
echo "app_pid=$pid"
echo "marker=th-launch"
`;
}

/** Seconds the sweep step waits for the pane; the control has five items. */
export const SWEEP_WAIT = { contract: 2400, control: 240 };

/** Wait for the pane's sweep to end, up to the run's wait, and report how far it came. */
export function sweepScript(control: boolean): string {
	const wait = control ? SWEEP_WAIT.control : SWEEP_WAIT.contract;
	return `start=$(date +%s)
i=0
while [ ! -e "${P}/out/pane.done" ] && [ $i -lt ${wait * 2} ]; do sleep 0.5; i=$((i+1)); done
if [ -e "${P}/out/items.txt.done" ]; then echo "sweep=done"; elif [ -e "${P}/out/pane.done" ]; then echo "sweep=stopped"; else echo "sweep=timeout"; fi
echo "sweep_seconds=$(( $(date +%s) - start ))"
echo "sweep_lines=$(grep -c . "${P}/out/items.txt" 2> /dev/null || echo 0)"
echo "sweep_err_lines=$(grep -c . "${P}/out/sweep.err" 2> /dev/null || echo 0)"
echo "marker=th-sweep"
`;
}

/** SIGTERM the recorded pid and wait up to 30 s for it to end. */
export function endScript(): string {
	return `${STOP}
pid=$(cat "${P}/out/app-pid") || stop no-pid
test "$(ps -o comm= -p "$pid")" = "${TH_APP}/Contents/MacOS/yenverify" || stop not-the-copy
kill -TERM "$pid" || stop kill
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended=no"; else echo "ended=yes"; fi
echo "marker=th-end"
`;
}

/** Print every item line of the sweep and what else the clone holds after the run. */
export function collectScript(): string {
	return `grep -E '^(t|s|sweep)\\.[A-Za-z0-9.]+=' "${P}/out/items.txt" 2> /dev/null || true
echo "clt_installer_processes=$(ps -A -o comm= | grep -c 'Install Command Line Developer Tools' || true)"
echo "yenverify_left=$(pgrep -x yenverify | wc -l | tr -d ' ')"
echo "marker=th-collect"
`;
}

export interface ThemeStep {
	name: string;
	script: string;
	/** The step's limit. */
	seconds: number;
	/** What the step is expected to take. */
	expect: number;
}

/** The run's steps after th-identify and the push of the copy. */
export function themeSteps(appSha: string, control: boolean): ThemeStep[] {
	const wait = control ? SWEEP_WAIT.control : SWEEP_WAIT.contract;
	return [
		{ name: "th-tools", script: toolsScript(control), seconds: 120, expect: 5 },
		{ name: "th-app", script: appScript(appSha), seconds: 300, expect: 60 },
		{ name: "th-user", script: userScript(control), seconds: 60, expect: 2 },
		{
			name: "th-validate",
			script: validateScript(control),
			seconds: 120,
			expect: 5,
		},
		{ name: "th-launch", script: launchScript(), seconds: 120, expect: 10 },
		{
			name: "th-sweep",
			script: sweepScript(control),
			seconds: wait + 120,
			expect: control ? 20 : 900,
		},
		{ name: "th-end", script: endScript(), seconds: 120, expect: 5 },
		{ name: "th-collect", script: collectScript(), seconds: 120, expect: 5 },
	];
}

// ---- the record and its judgment ----

export interface ThemeRecord {
	id: string;
	control: boolean;
	copy: { commit: string; version: string; exe_sha256: string };
	themes: { count: string; digest: string };
	/** Every `t.`, `s.` and `sweep.` line of the collect step. */
	items: Record<string, string>;
	steps: Record<string, Record<string, string>>;
}

/** The item lines of the collect step, apart from its other markers. */
export function splitCollect(kv: Record<string, string>): {
	items: Record<string, string>;
	rest: Record<string, string>;
} {
	const items: Record<string, string> = {};
	const rest: Record<string, string> = {};
	for (const [k, v] of Object.entries(kv)) {
		if (/^(?:t|s|sweep)\./.test(k)) items[k] = v;
		else rest[k] = v;
	}
	return { items, rest };
}

export interface Item {
	n: string;
	rc: string;
	said: string;
	sentinel: string;
	reply: string[];
	expect: string[];
	alt: string[] | null;
	guest: string;
}

const COLOR = /^(?:[0-9a-f]{6}|none)$/;
const colors = (s: string): string[] | null => {
	const xs = s.split(",");
	return xs.length === COLOR_KEYS.length && xs.every((x) => COLOR.test(x))
		? xs
		: null;
};

/** One item line; null when it does not have the shape the sweep writes. */
export function parseItem(value: string | undefined): Item | null {
	const f = value?.split("|");
	if (f?.length !== 8) return null;
	const [n, rc, said, sentinel, reply, expect, alt, guest] = f as [
		string,
		string,
		string,
		string,
		string,
		string,
		string,
		string,
	];
	const r = colors(reply);
	const x = expect === "=" ? r : colors(expect);
	const a = alt === "-" ? null : colors(alt);
	if (!r || !x || (alt !== "-" && !a)) return null;
	return { n, rc, said, sentinel, reply: r, expect: x, alt: a, guest };
}

const same = (a: string[] | null, b: string[] | null) =>
	a !== null && b !== null && a.join(",") === b.join(",");
const complete = (xs: string[]) => !xs.includes("none");

/** The item's own fact: the reload ran and was applied, every reply came, and the replies are the file's colors. */
export function itemHolds(it: Item): boolean {
	return (
		["ok", "launch"].includes(it.sentinel) &&
		it.rc === "0" &&
		it.said === "yes" &&
		complete(it.reply) &&
		same(it.reply, it.expect)
	);
}

export interface ThemeFact {
	key: string;
	holds: boolean;
	/** For the control: whether the fact fails for the reason the control plants. */
	reason: boolean | null;
	observed: string;
}

const v = (r: ThemeRecord, k: string) => r.steps["th-validate"]?.[k];

/** Each special fact's extra clause in the contract, and the control's planted reason beside its alt colors. */
const EXTRA: Record<
	string,
	{ holds: (r: ThemeRecord) => boolean; reason: (r: ThemeRecord) => boolean }
> = {
	renamed: {
		holds: (r) => r.items["s.renamed.config"] === "shipped",
		reason: (r) => r.items["s.renamed.config"] === "engine",
	},
	pair: { holds: () => true, reason: () => true },
	missing: {
		holds: (r) => v(r, "v.exit") === "0" && v(r, "v.quiet") === "yes",
		reason: (r) => v(r, "v.exit") === "1" && v(r, "v.notfound") === "yes",
	},
	override: {
		holds: (r) => r.steps["th-user"]?.user_themes === "0",
		reason: (r) => r.steps["th-user"]?.user_changed_bytes === "1",
	},
};

const differing = (a: string[], b: string[]) =>
	a.filter((x, i) => x !== b[i]).length;

function specialFact(r: ThemeRecord, key: string): ThemeFact {
	const it = parseItem(r.items[`s.${key}`]);
	const extra = EXTRA[key] as (typeof EXTRA)[string];
	if (!it)
		return { key, holds: false, reason: false, observed: `s.${key} missing` };
	const holds = itemHolds(it) && extra.holds(r);
	// The control's own reason: the replies are the planted colors, and the
	// planted colors differ from the expected ones (by one value for the
	// override's one changed byte).
	const planted =
		it.alt !== null &&
		same(it.reply, it.alt) &&
		!same(it.alt, it.expect) &&
		(key !== "override" || differing(it.alt, it.expect) === 1);
	return {
		key,
		holds,
		reason: r.control ? planted && extra.reason(r) : null,
		observed: `n=${it.n} rc=${it.rc} said=${it.said} sentinel=${it.sentinel} reply=${same(it.reply, it.expect) ? "expected" : "other"}${it.alt ? ` alt=${same(it.reply, it.alt) ? "matched" : "other"}` : ""}`,
	};
}

/** Each fact of a record: the special facts, then one per swept theme. */
export function judgeThemes(r: ThemeRecord): ThemeFact[] {
	const specials = SPECIAL_FACTS.map((k) => specialFact(r, k));
	const sweep = Object.keys(r.items)
		.filter((k) => k.startsWith("t."))
		.sort()
		.map((key) => {
			const it = parseItem(r.items[key]);
			return {
				key,
				holds: it !== null && itemHolds(it),
				reason: null,
				observed: it
					? `n=${it.n} sentinel=${it.sentinel} reply=${same(it.reply, it.expect) ? "expected" : "other"}`
					: "unreadable",
			};
		});
	return [...specials, ...sweep];
}

export interface Expected {
	/** The signed candidate's commit. */
	commit: string;
	/** The theme count and digest of the candidate's manifest, as the copy's `th-app` computes them. */
	count: number;
	digest: string;
	/** The record key of each theme the candidate ships. */
	keys: string[];
	/** The digest `listScript` gives when the engine lists exactly these themes. */
	listDigest: string;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** What a record of this commit must show for themes shipped under these file names with these digests (`DIGEST_PL`'s order and text). */
export function expectedOf(
	commit: string,
	themes: { name: string; sha256: string }[],
): Expected {
	const sorted = [...themes].sort((a, b) =>
		Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)),
	);
	return {
		commit,
		count: sorted.length,
		digest: sha256(sorted.map((t) => `${t.name}\t${t.sha256}\n`).join("")),
		keys: sorted.map((t) => nameKey(t.name)),
		listDigest: sha256(sorted.map((t) => `${t.name}\n`).join("")),
	};
}

function standingFindings(r: ThemeRecord, want: Expected): string[] {
	const out: string[] = [];
	if (r.copy.commit !== want.commit)
		out.push(`the copy carries commit ${r.copy.commit}, not ${want.commit}`);
	if (r.themes.count !== String(want.count) || r.themes.digest !== want.digest)
		out.push("the copy's theme folder is not the candidate's");
	const list = r.steps["th-app"] ?? {};
	if (
		list.list_count !== String(want.count) ||
		list.list_resources !== String(want.count) ||
		list.list_digest !== want.listDigest
	)
		out.push(
			"the engine's theme list (+list-themes --plain) is not the candidate's theme names",
		);
	if (r.steps["th-end"]?.ended !== "yes")
		out.push("the launch did not end by SIGTERM");
	if (r.steps["th-tools"]?.user_config_before !== "absent")
		out.push("the clone held a user config folder before the run");
	const ref = parseItem(r.items["s.ref"]);
	if (ref?.sentinel !== "ok" || !complete(ref.reply))
		out.push("the reference item has no complete reply");
	return [...out, ...itemFindings(r)];
}

/** An item line that does not parse, or whose guest verdict is not the judge's. */
function itemFindings(r: ThemeRecord): string[] {
	return Object.entries(r.items).flatMap(([k, it]) => {
		if (!/^[ts]\.[A-Za-z0-9]+$/.test(k) || k === "s.appearance") return [];
		const p = parseItem(it);
		if (!p) return [`${k} is unreadable`];
		return p.guest !== (itemHolds(p) ? "yes" : "no")
			? [`${k}: the guest's verdict differs from the judge's`]
			: [];
	});
}

function sweepFindings(r: ThemeRecord, want: Expected): string[] {
	const out: string[] = [];
	if (r.steps["th-sweep"]?.sweep !== "done")
		out.push(
			`the sweep did not end: ${r.steps["th-sweep"]?.sweep ?? "no step"} ${r.items["sweep.stop"] ?? ""}`.trim(),
		);
	const got = new Set(Object.keys(r.items).filter((k) => k.startsWith("t.")));
	const missing = want.keys.filter((k) => !got.has(k));
	const extra = [...got].filter((k) => !want.keys.includes(k));
	if (missing.length > 0)
		out.push(`${missing.length} shipped themes have no item`);
	if (extra.length > 0) out.push(`${extra.length} items name no shipped theme`);
	return out;
}

/** Why a record does not stand: a wrong run or copy, an unfinished sweep, or a control fact that holds or fails for another reason. */
export function themeFindings(r: ThemeRecord, want: Expected): string[] {
	const plan = TH_RUNS[r.id];
	if (!plan) return [`${r.id}: no such run`];
	const out = [
		...(r.control !== plan.control ? ["the control mark is wrong"] : []),
		...standingFindings(r, want),
	];
	if (plan.control) {
		for (const f of judgeThemes(r)) {
			if (f.holds) out.push(`the control does not fail ${f.key}`);
			else if (f.reason !== true)
				out.push(
					`the control fails ${f.key} for another reason: ${f.observed}`,
				);
		}
		if (Object.keys(r.items).some((k) => k.startsWith("t.")))
			out.push("the control swept bundled themes");
	} else {
		out.push(...sweepFindings(r, want));
	}
	return out.map((f) => `${r.id}: ${f}`);
}
