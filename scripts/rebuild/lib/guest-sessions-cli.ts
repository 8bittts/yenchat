// The guest side of the CLI contract runs (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest): the installed candidate's own `bin/yen`
// and shell integration, run from a synthetic home with stand-ins on PATH and
// no app running. Each check prints one `c_<label>=<value>` marker; the labels
// and the values they must give are `CLI_FACTS` in the plan. No key, mouse or
// clipboard event is sent, and no app is started or asked.

import { APP_PATH } from "./guest-run";
import { IN_PLACE_UNLAUNCHED, SE_DIR } from "./guest-sessions";
import {
	CLI_WRAPPERS,
	WRAPPER_GROUPS,
	type WrapperGroup,
} from "./guest-sessions-plan";

/** The texts the checks look for, from the ECA rows and the reference tests they cite. */
export const CLI_TEXT = {
	pathLine: `export PATH="${APP_PATH}/Contents/Resources/bin:$PATH"`,
	fishLine: `fish_add_path ${APP_PATH}/Contents/Resources/bin`,
	tcsh: "Unknown shell: tcsh\nSupported: zsh, bash, fish\n",
	notFound: "browse: YEN CLI not found",
	notFoundTail: "YEN CLI not found (YEN_BIN_DIR/YEN_RESOURCES_DIR unavailable)",
	floor: "YEN requires macOS 27.0 or later.\n",
	unknown: [
		"Unknown command: frobnicate",
		"Run yen help to see available commands.",
	],
	helpSessions: "yen sessions attach <id>",
	helpWeb: "yen web open",
	helpNope: "Unknown command: nope",
	settings: "Cmd+,",
	configUsage: "Usage: yen config [reset]",
	cancelled: "Reset cancelled.",
	noFile: "Config file does not exist. Using YEN defaults.",
	notDirectory: "not a directory",
	paneUsage: "Run 'yen pane --help' for usage.",
	lazygitMissing: "lazygit is not available.",
	usageMissing: "Show Token Usage",
	webDown: "YEN.app is not running",
} as const;

/** The name the CLI posts a web command under; the listener also hears `<name>.probe`, the sentinel's. */
export const WEB_COMMAND = "com.yenchat.yen.webCommand";

/**
 * The public `yen` commands of the Terminal Commands table of
 * `_docs/12-commands.md`, aliases written `primary (alias1, alias2)`. The
 * `y` row is left out: it is a function of YEN-launched shells, not a `yen`
 * command, so the CLI's listing does not name it.
 */
export function terminalCommands(doc: string): string[] {
	const start = doc.indexOf("\n## Terminal Commands\n");
	if (start < 0)
		throw new Error("the commands doc has no Terminal Commands table");
	const end = doc.indexOf("\n## ", start + 1);
	const rows = doc
		.slice(start, end < 0 ? undefined : end)
		.split("\n")
		.filter((l) => l.startsWith("| `"))
		.map((l) => l.split(" | ").map((c) => c.replace(/^\| |\s*\|$/g, "")));
	const out: string[] = [];
	for (const [cell = "", description = "", visible = ""] of rows) {
		if (visible.trim() !== "Yes") continue;
		if (description.includes("only in YEN-launched shells")) continue;
		const text = cell.replaceAll("`", "");
		for (const c of text.split(/, (?![^()]*\))/)) out.push(c.trim());
	}
	if (out.length === 0)
		throw new Error("the Terminal Commands table lists no command");
	for (const c of out)
		need(/^[a-z]+( [a-z]+)?( \([a-z]+(, [a-z]+)*\))?$/.test(c), "command");
	return out;
}

/** The pane the `yen pane` checks name; no app has it. */
const SURFACE = "5E0F7A52-1D3C-4B8E-9F21-0A6B3C4D5E6F";
/** The key the reset check plants in the app's domain, and removes after. */
const SENTINEL = "YENCliResetSentinel";
const DOMAIN = "com.yenchat.yen";
const SAFE = /^[A-Za-z0-9 ._/+=():<>,|-]*$/;

function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

/** The builtins line of the release surface baseline, after its `cli-builtins:` tag. */
export function baselineBuiltins(text: string): string {
	const line = text
		.split("\n")
		.find((l) => l.startsWith("cli-builtins:commands+=("));
	if (!line?.endsWith(")"))
		throw new Error("the baseline has no cli-builtins line");
	return line.slice("cli-builtins:".length);
}

/** Where one run of the body puts and finds things; the guest uses the installed app. */
export interface CliPlace {
	app: string;
	dir: string;
	defaults: string;
	/** The web command name the listener hears; a desk run gives its own, so no post reaches an app on that Mac. */
	web?: string;
}

const GUEST: CliPlace = {
	app: APP_PATH,
	dir: `${SE_DIR}/cli`,
	defaults: "/usr/bin/defaults",
};

const heredoc = (path: string, text: string, tag: string) =>
	`cat > ${path} <<'${tag}'\n${text}\n${tag}\n`;

/** A check: `cond` is sh, and the marker says whether it held. */
const ok = (label: string, cond: string) =>
	`if ${cond}; then echo "c_${label}=yes"; else echo "c_${label}=no"; fi`;

// The stand-in `yen` writes each call as one line in one write: the bash
// integration starts its own `yen ide detect` beside a wrapper's call.
const SETUP = `H="$W/home"; S="$W/stub"; F="$W/fake"; V="$W/floor"; O="$W/out"; C="$W/copy"
mkdir "$W"
mkdir -p "$H" "$S" "$F" "$V" "$O" "$C/bin"
P="$S:$F:/usr/bin:/bin:/usr/sbin:/sbin"
PP=""; SID=""; CL=""; XT=""; FB=""; TD=""; UR=""; SB=""; SS=""
${heredoc(
	'"$S/yen"',
	`#!/bin/sh
l=""; for a in "$@"; do l="$l$a|"; done
printf '%s\\n' "$l" >> "\${YEN_STUB_LOG:-/dev/null}"`,
	"YEN_CLI_STUB",
)}for n in browse files fm; do printf '#!/bin/sh\\necho FAKE\\n' > "$F/$n"; done
for n in fastfetch btop; do printf '#!/bin/sh\\ntouch "%s/path-copy-ran"\\necho FAKE\\n' "$W" > "$F/$n"; done
for n in monitor resources fetch fast yengit lazygit gitlazy gityen; do printf '#!/bin/sh\\necho FAKE\\n' > "$F/$n"; done
chmod 755 "$S/yen" "$F"/*
cli() {
  _n=$1; _i=$2; shift 2
  rc=0
  env -i HOME="$H" PATH="\${PP:-$P}" NODE_ENV=test YEN_STUB_LOG="$O/$_n.log" \${SID:+YEN_SURFACE_ID=$SID} \${CL:+YEN_LIB=$CL} \${XT:+SHELLOPTS=xtrace} \${FB:+YEN_ALLOW_SYSTEM_BIN_FALLBACK=$FB} \${TD:+TERM=dumb} \${UR:+YEN_TOKEN_USAGE_REPORT=$UR} \${SB:+YEN_SSH_BIN=$SB} \${SS:+YEN_SESSIONS_DIR=$SS} perl -e 'alarm 30; exec @ARGV or exit 127' "$Y" "$@" < "$_i" > "$O/$_n.out" 2>&1 || rc=$?
  perl -pi -e 's/\\e\\[[0-9;]*m//g' "$O/$_n.out"
  echo "$rc" > "$O/$_n.rc"
}
rc() { cat "$O/$1.rc"; }
has() { grep -qF -- "$2" "$O/$1.out"; }
lacks() { ! grep -qF -- "$2" "$O/$1.out"; }
no_y() { ! grep -qE '^(function )?y ?\\(\\)|^alias y=' "$O/$1.out"; }
word() { printf '%s' "$(cat "$O/$1.out")" | tr -c 'A-Za-z0-9._-' '_' | cut -c1-40; }
`;

function initChecks(control: boolean): string {
	const wrappers = CLI_WRAPPERS.join(" ");
	return `: > "$H/.zshrc"
z0=$(shasum -a 256 < "$H/.zshrc")
cli init-zsh /dev/null init ${control ? "bash" : "zsh"}
cli init-bare /dev/null init
z1=$(shasum -a 256 < "$H/.zshrc")
echo "c_init-zsh.exit=$(rc init-zsh)"
${ok("init-zsh.path-line", `grep -qxF -- '${CLI_TEXT.pathLine}' "$O/init-zsh.out"`)}
${ok("init-zsh.yen-function", `grep -qx 'yen() {' "$O/init-zsh.out"`)}
w=0
for n in ${wrappers}; do if grep -qE "^$n\\(\\) \\{ yen " "$O/init-zsh.out"; then w=$((w+1)); fi; done
echo "c_init-zsh.wrappers=$w"
${ok("init-zsh.handler", `grep -qx 'command_not_found_handler() {' "$O/init-zsh.out"`)}
${ok("init-zsh.no-y", "no_y init-zsh")}
${ok("init-zsh.zshrc-unchanged", `[ -f "$H/.zshrc" ] && [ "$z0" = "$z1" ]`)}
${ok("init-bare.same", `cmp -s "$O/init-zsh.out" "$O/init-bare.out"`)}
cli init-zsh-ref /dev/null init zsh
cli init-bash-ref /dev/null init bash
cli init-bash /dev/null init ${control ? "zsh" : "bash"}
echo "c_init-bash.exit=$(rc init-bash)"
grep -E '^[a-z]+\\(\\) \\{ ' "$O/init-zsh-ref.out" | sort > "$W/wrappers-zsh" || true
grep -E '^[a-z]+\\(\\) \\{ ' "$O/init-bash.out" | sort > "$W/wrappers-bash" || true
${ok("init-bash.same-wrappers", `[ -s "$W/wrappers-zsh" ] && cmp -s "$W/wrappers-zsh" "$W/wrappers-bash"`)}
${ok("init-bash.handler", `grep -qx 'command_not_found_handle() {' "$O/init-bash.out"`)}
${ok("init-bash.no-y", "no_y init-bash")}
rc=0
env -i HOME="$H" PATH="$P" /bin/bash --noprofile --norc -c ". '$O/init-bash.out'" < /dev/null > "$O/init-bash-sourced.out" 2>&1 || rc=$?
echo "c_init-bash.sourced.exit=$rc"
cli fish /dev/null init ${control ? "zsh" : "fish"}
cli tcsh /dev/null init ${control ? "bash" : "tcsh"}
echo "c_fish.exit=$(rc fish)"
code=$(grep -v '^#' "$O/fish.out" | grep -v '^$' || true)
${ok("fish.only-path-line", `[ "$code" = '${CLI_TEXT.fishLine}' ]`)}
echo "c_tcsh.exit=$(rc tcsh)"
${heredoc('"$W/e-tcsh"', CLI_TEXT.tcsh.replace(/\n$/, ""), "YEN_CLI_TCSH")}${ok("tcsh.text", `cmp -s "$W/e-tcsh" "$O/tcsh.out"`)}
`;
}

/** The names a wrapper case calls, the file of the calls it expects, and the suffix of its labels. */
interface Calls {
	names: readonly string[];
	expected: string;
	suffix: string;
}
const BROWSE: Calls = {
	names: ["browse", "files", "fm"],
	expected: '"$W/e-calls"',
	suffix: "",
};
const groupCalls = (g: WrapperGroup): Calls => ({
	names: WRAPPER_GROUPS[g].names,
	expected: `"$W/e-calls-${g}"`,
	suffix: `-${g}`,
});

/** One wrapper case: a shell file that sources `source` (none in the control) and calls each name with `a 'b c'`. Only the wrappers' calls are compared: the bash integration also asks `yen ide detect` for its automatic context. A group case also needs no FAKE in its output. */
function wrapperCase(
	base: string,
	shell: "zsh" | "bash",
	source: string,
	control: boolean,
	afterSource = "",
	calls: Calls = BROWSE,
): string {
	const name = `${base}${calls.suffix}`;
	const noFake = calls === BROWSE ? "" : ` && ! grep -q FAKE "$O/${name}.out"`;
	const file = `"$W/w-${name}.sh"`;
	const run =
		shell === "zsh"
			? `/bin/zsh -f ${file}`
			: `/bin/bash --noprofile --norc -ic ". '$W/w-${name}.sh'"`;
	return `cat > ${file} <<EOF_W
YEN_BIN_DIR='$S'
export YEN_STUB_LOG='$O/${name}.log'
${control ? "" : `. '${source}'\n${afterSource}`}${calls.names.map((n) => `${n} a 'b c'`).join("\n")}
EOF_W
env -i HOME="$H" PATH="$F:/usr/bin:/bin" ${run} < /dev/null > "$O/${name}.out" 2>&1 || true
${ok(`${name}.calls`, `grep -E "^(${calls.names.join("|")})\\|" "$O/${name}.log" 2> /dev/null | cmp -s ${calls.expected} -${noFake}`)}
`;
}

/** A group with neither folder set: each in-app wrapper must print its own refusal and return 127; the count says how many did. */
function unsetGroup(
	shell: "zsh" | "bash",
	source: string,
	control: boolean,
	g: WrapperGroup,
): string {
	const name = `${shell}-unset-${g}`;
	const file = `"$W/w-${name}.sh"`;
	const names = WRAPPER_GROUPS[g].names;
	const run =
		shell === "zsh"
			? `/bin/zsh -f ${file}`
			: `/bin/bash --noprofile --norc -ic ". '$W/w-${name}.sh'"`;
	return `cat > ${file} <<EOF_W
unset YEN_BIN_DIR YEN_RESOURCES_DIR
${control ? "" : `. '${source}'\n`}${names.map((n) => `${n} x; echo "rc_${n}=\\$?"`).join("\n")}
EOF_W
env -i HOME="$H" PATH="$F:/usr/bin:/bin" ${run} < /dev/null > "$O/${name}.out" 2>&1 || true
n=0
for w in ${names.join(" ")}; do if grep -qxF "$w: ${CLI_TEXT.notFoundTail}" "$O/${name}.out" && grep -qx "rc_$w=127" "$O/${name}.out"; then n=$((n+1)); fi; done
echo "c_${name}.refused=$n"
`;
}

/** Reads a shell file and prints each single-line app wrapper as `<name> <what it passes>`, each companion retirement stub as `<name> retired` and each retired-command stub as `<name> retired-command`, sorted. */
const SET_PL = String.raw`use strict; use warnings;
my %out;
while (<>) {
  chomp;
  if (/^(?:function )?([a-z]+)(?:\(\))? \{ _yen_run_app_command (.+?) "\$@"; \}$/) { $out{$1} = $2; next }
  if (/^([a-z]+)\(\) \{ yen (.+?) "\$@"; \}$/) { $out{$1} = $2; next }
  if (/^(?:function )?([a-z]+)(?:\(\))? \{ (?:_yen_retired_companion_command ([a-z]+);|echo "([a-z]+): retired YEN companion command; [^"]*" >&2; return 127;) \}$/) { $out{$1} = 'retired' if ($2 // $3) eq $1; next }
  if (/^(?:function )?([a-z]+)(?:\(\))? \{ _yen_retired_command ([a-z]+); \}$/) { $out{$1} = 'retired-command' if $2 eq $1; next }
}
print "$_ $out{$_}\n" for sort keys %out;`;

/** What each wrapper passes: files and fm pass browse, the others their own name. */
const PASSES: Record<string, string> = {
	files: "browse",
	fm: "browse",
};
const RETIRED = ["chat", "mail", "email", "calendar"];
/** The in-app stubs of the wrappers of the retired `yen ide` (decision ide-removal). */
const RETIRED_COMMANDS = ["yenide", "yenwhy"];
/** The wrapper set of the in-app integration (`inApp`) or of `yen init`, in the checker's order. */
export function wrapperSet(inApp: boolean): string {
	return [
		...CLI_WRAPPERS.map((n) => `${n} ${PASSES[n] ?? n}`),
		...RETIRED.map((n) => `${n} retired`),
		...(inApp ? RETIRED_COMMANDS.map((n) => `${n} retired-command`) : []),
	]
		.sort()
		.join("\n");
}

/** The integration with neither folder set: the wrapper must refuse with 127. */
function unsetCase(
	name: string,
	shell: "zsh" | "bash",
	source: string,
	control: boolean,
): string {
	const file = `"$W/w-${name}.sh"`;
	const run =
		shell === "zsh"
			? `/bin/zsh -f ${file}`
			: `/bin/bash --noprofile --norc -ic ". '$W/w-${name}.sh'"`;
	return `cat > ${file} <<EOF_W
unset YEN_BIN_DIR YEN_RESOURCES_DIR
${control ? "" : `. '${source}'\n`}browse x
echo "rc=\\$?"
EOF_W
env -i HOME="$H" PATH="$F:/usr/bin:/bin" ${run} < /dev/null > "$O/${name}.out" 2>&1 || true
echo "c_${name}.exit=$(sed -n 's/^rc=//p' "$O/${name}.out" | tail -1)"
${ok(`${name}.text`, `has ${name} '${CLI_TEXT.notFound}'`)}
`;
}

function wrapperChecks(control: boolean): string {
	const zsh = "$R/yen/shell-integration/zsh/yen-integration";
	const bash = "$R/yen/shell-integration/bash/yen.bash";
	const stubFirst = `PATH='$S':\\$PATH\n`;
	return `${heredoc('"$W/e-calls"', ["browse|a|b c|", "browse|a|b c|", "browse|a|b c|"].join("\n"), "YEN_CLI_CALLS")}${wrapperCase("zsh-integration", "zsh", zsh, control)}${wrapperCase("bash-integration", "bash", bash, control)}${wrapperCase("zsh-init", "zsh", "$O/init-zsh-ref.out", control, stubFirst)}${wrapperCase("bash-init", "bash", "$O/init-bash-ref.out", control, stubFirst)}${ok("fake.never", `! cat "$O/zsh-integration.out" "$O/bash-integration.out" "$O/zsh-init.out" "$O/bash-init.out" | grep -q FAKE`)}
${unsetCase("zsh-unset", "zsh", zsh, control)}${unsetCase("bash-unset", "bash", bash, control)}${(
	Object.keys(WRAPPER_GROUPS) as WrapperGroup[]
)
	.map(
		(g) =>
			`${heredoc(
				`"$W/e-calls-${g}"`,
				WRAPPER_GROUPS[g].names.map((n) => `${n}|a|b c|`).join("\n"),
				"YEN_CLI_CALLS",
			)}${wrapperCase("zsh-integration", "zsh", zsh, control, "", groupCalls(g))}${wrapperCase("bash-integration", "bash", bash, control, "", groupCalls(g))}${wrapperCase("zsh-init", "zsh", "$O/init-zsh-ref.out", control, stubFirst, groupCalls(g))}${wrapperCase("bash-init", "bash", "$O/init-bash-ref.out", control, stubFirst, groupCalls(g))}${unsetGroup("zsh", zsh, control, g)}${unsetGroup("bash", bash, control, g)}`,
	)
	.join(
		"",
	)}${heredoc('"$W/set.pl"', SET_PL, "YEN_CLI_SET")}${heredoc('"$W/e-set-app"', wrapperSet(!control), "YEN_CLI_SET_APP")}${heredoc('"$W/e-set-init"', wrapperSet(control), "YEN_CLI_SET_INIT")}${ok("set.zsh-integration", `perl "$W/set.pl" "${zsh}" | cmp -s "$W/e-set-app" -`)}
${ok("set.bash-integration", `perl "$W/set.pl" "${bash}" | cmp -s "$W/e-set-app" -`)}
${ok("set.zsh-init", `perl "$W/set.pl" "$O/init-zsh-ref.out" | cmp -s "$W/e-set-init" -`)}
${ok("set.bash-init", `perl "$W/set.pl" "$O/init-bash-ref.out" | cmp -s "$W/e-set-init" -`)}
`;
}

function toolChecks(control: boolean): string {
	return `${
		control
			? `cp -R "$R/lib" "$R/commands" "$C/"
for t in fastfetch btop; do printf '#!/bin/sh\\necho stand-in\\n' > "$C/bin/$t"; chmod 755 "$C/bin/$t"; done
CL="$C/lib"
`
			: ""
	}for t in fastfetch btop monitor resources fetch fast; do
  case "$t" in monitor|resources) b=btop ;; fetch|fast) b=fastfetch ;; *) b="$t" ;; esac
  rc=0
  env -i HOME="$H" PATH="$P" NODE_ENV=test SHELLOPTS=xtrace \${CL:+YEN_LIB=$CL} perl -e 'alarm 30; exec @ARGV or exit 127' "$Y" "$t" --version < /dev/null > "$O/$t.out" 2> "$O/$t.trace" || rc=$?
  echo "c_$t.exit=$rc"
  ran=$(awk '$1 ~ /^[+]+$/ && $2 == "exec" { p = $3 } END { print p }' "$O/$t.trace")
  if [ "$ran" = "$B/$b" ]; then echo "c_$t.bundled=yes"; else echo "c_$t.bundled=no"; fi
done
CL=""
${ok("path-copy.never", `[ ! -e "$W/path-copy-ran" ]`)}
printf '#!/bin/sh\\necho ${control ? "27.0" : "26.0"}\\n' > "$V/sw_vers"
chmod 755 "$V/sw_vers"
PP="$V:$P"
cli floor /dev/null version
PP=""
echo "c_floor.exit=$(rc floor)"
${heredoc('"$W/e-floor"', CLI_TEXT.floor.replace(/\n$/, ""), "YEN_CLI_FLOOR")}${ok("floor.text", `cmp -s "$W/e-floor" "$O/floor.out"`)}
`;
}

/** The flags with which `yen bios` hands everything to plain fastfetch (tests/258). */
const LOGO_FLAGS = [
	"--logo",
	"--logo-type",
	"--file",
	"--file-raw",
	"--data",
	"--data-raw",
	"--raw",
	"--sixel",
	"--kitty",
	"--kitty-direct",
	"--kitty-icat",
	"--iterm",
	"--chafa",
];
/** The config and structure flags that keep the logo and drop the layout (tests/258). */
const LAYOUT_FORMS = [
	["-c", "mine.jsonc"],
	["--config", "mine.jsonc"],
	["--config=mine.jsonc"],
	["-s", "os:cpu"],
	["--structure", "os:cpu"],
	["--structure=os:cpu"],
];

/** Reads the arguments and input the fastfetch stand-in recorded: `plain`, `tail <args>` or `exact <args>`. */
const BIOS_PL = String.raw`use strict; use warnings; use JSON::PP;
my ($mode, $args, $stdin, @want) = @ARGV;
local $/;
open(my $f, '<', $args) or exit 1; my $raw = <$f>; close $f;
my @a = split /\0/, $raw, -1; pop @a if @a && $a[-1] eq '';
open(my $s, '<', $stdin) or exit 1; my $in = <$s>; $in = '' unless defined $in; close $s;
sub after { my ($k) = @_; for my $i (0 .. $#a - 1) { return $a[$i + 1] if $a[$i] eq $k } return '' }
if ($mode eq 'plain') {
  exit 1 unless after('--logo-type') eq 'data-raw' && after('--config') eq '-';
  my @rows = split /\n/, after('--logo'), -1;
  exit 1 unless @rows > 2 && $rows[0] eq '' && $rows[1] eq '';
  my @drawn = grep { $_ ne '' } @rows[2 .. $#rows];
  exit 1 unless @drawn == 7 && !grep { !/^\e\[38;2;\d+;\d+;\d+m.*\xE2\x96\x88/ } @drawn;
  my $d = eval { decode_json($in) };
  exit 1 unless ref $d eq 'HASH' && ref $d->{modules} eq 'ARRAY' && grep { !ref($_) && $_ eq 'title' } @{ $d->{modules} };
  exit 0;
}
if ($mode eq 'tail') {
  exit 1 unless @a >= @want && join("\0", @a[$#a - $#want .. $#a]) eq join("\0", @want);
  exit 1 unless grep { $_ eq '--logo' } @a;
  exit 1 if grep { $_ eq '-' } @a;
  exit 1 if $in ne '';
  exit 0;
}
exit(join("\0", @a) eq join("\0", @want) ? 0 : 1) if $mode eq 'exact';
exit 1;`;

/**
 * The commands that start a bundled tool, run from a copy of the candidate's
 * `lib` and `commands` (`YEN_LIB`) whose `bin` holds recording stand-ins, as
 * tests/258 runs them; `browse` runs from the installed app, and bash traces
 * which launcher it starts.
 */
function copyChecks(control: boolean): string {
	const bios = (name: string, args: string[], check: string) =>
		`/bin/rm -f "$K/bin/args" "$K/bin/stdin"
cli ${name} /dev/null bios ${args.join(" ")}
if [ "$(rc ${name})" = 0 ] && perl "$W/bios.pl" ${check} "$K/bin/args" "$K/bin/stdin"${check === "plain" ? "" : ` ${args.join(" ")}`}; then n_ok=$((n_ok+1)); fi`;
	const layout = LAYOUT_FORMS.map((form, i) =>
		bios(`bios-form-${i + 1}`, control ? ["--pipe"] : form, "tail"),
	);
	const pass = LOGO_FLAGS.flatMap((flag) =>
		control ? [["--color", "x"], ["--color=x"]] : [[flag, "x"], [`${flag}=x`]],
	).map((given, i) =>
		bios(`bios-pass-${i + 1}`, ["--pipe", ...given], "exact"),
	);
	return `K="$W/kopy"
mkdir -p "$K/bin"
cp -R "$R/lib" "$R/commands" "$K/"
${heredoc('"$W/bios.pl"', BIOS_PL, "YEN_CLI_BIOS")}${heredoc(
	'"$K/bin/fastfetch"',
	`#!/bin/sh
d=$(dirname "$0")
printf '%s\\0' "$@" > "$d/args"
cat > "$d/stdin"`,
	"YEN_CLI_FF",
)}${heredoc(
	'"$K/bin/lazygit"',
	`#!/bin/sh
l=""; for a in "$@"; do l="$l$a|"; done
printf '%s\\n' "$l" >> "$(dirname "$0")/lazygit.log"`,
	"YEN_CLI_LG",
)}printf '#!/bin/sh\\nl=""; for a in "$@"; do l="$l$a|"; done\\nprintf "%%s\\\\n" "$l" >> "%s/path-lazygit.log"\\n' "$W" > "$F/lazygit"
chmod 755 "$K/bin/fastfetch" "$K/bin/lazygit" "$F/lazygit"
CL="$K/lib"
n_ok=0
${bios("bios-plain", control ? ["--logo", "x"] : [], "plain")}
echo "c_bios-plain.exit=$(rc bios-plain)"
if [ "$n_ok" = 1 ]; then echo "c_bios-plain.logo=yes"; else echo "c_bios-plain.logo=no"; fi
n_ok=0
${layout.join("\n")}
echo "c_bios-layout.forms=$n_ok"
n_ok=0
${pass.join("\n")}
echo "c_bios-pass.exact=$n_ok"
cli yengit /dev/null yengit --version
echo "c_yengit.exit=$(rc yengit)"
${ok("yengit.bundled", `tail -1 "$K/bin/lazygit.log" 2> /dev/null | grep -q -- '--version|$'`)}
${ok("yengit.path-unused", `[ ! -e "$W/path-lazygit.log" ]`)}
for t in lazygit gitlazy gityen; do
  n0=$(wc -l < "$K/bin/lazygit.log" 2> /dev/null || echo 0)
  cli "$t-route" /dev/null ${control ? "help" : '"$t"'} --version
  n1=$(wc -l < "$K/bin/lazygit.log" 2> /dev/null || echo 0)
  echo "c_$t-route.exit=$(rc "$t-route")"
  if [ "$n1" -eq $((n0 + 1)) ] && tail -1 "$K/bin/lazygit.log" | grep -q -- '--version|$'; then echo "c_$t-route.bundled=yes"; else echo "c_$t-route.bundled=no"; fi
done
${control ? "" : 'mv "$K/bin/lazygit" "$K/lazygit.off"\n'}cli yengit-refused /dev/null yengit --version
echo "c_yengit-refused.exit=$(rc yengit-refused)"
${ok("yengit-refused.text", `has yengit-refused '${CLI_TEXT.lazygitMissing}' && [ ! -e "$W/path-lazygit.log" ]`)}
FB=1
cli yengit-fallback /dev/null yengit --version
FB=""
echo "c_yengit-fallback.exit=$(rc yengit-fallback)"
${ok("yengit-fallback.path", `tail -1 "$W/path-lazygit.log" 2> /dev/null | grep -q -- '--version|$'`)}
CL=${control ? '"$C/lib"' : '""'}; XT=1; TD=1
cli browse-1 /dev/null browse a 'b c'
cli browse-2 /dev/null files a 'b c'
cli browse-3 /dev/null fm a 'b c'
CL=""; XT=""; TD=""
routes=0
for k in 1 2 3; do if awk '/^[+]+ exec / { sub(/^[+]+ exec /, ""); print }' "$O/browse-$k.out" | grep -qxF "$B/browse a 'b c'"; then routes=$((routes+1)); fi; done
echo "c_browse.routes=$routes"
`;
}

function helpChecks(control: boolean): string {
	const [u1, u2] = CLI_TEXT.unknown;
	return `cli unknown /dev/null ${control ? "help" : "frobnicate"}
echo "c_unknown.exit=$(rc unknown)"
${ok("unknown.text", `has unknown '${u1}' && has unknown '${u2}'`)}
cli help-sessions /dev/null help ${control ? "nope" : "sessions"}
cli help-web /dev/null help ${control ? "nope" : "web"}
cli help-nope /dev/null help nope
echo "c_help-sessions.exit=$(rc help-sessions)"
${ok("help-sessions.text", `has help-sessions '${CLI_TEXT.helpSessions}' && lacks help-sessions 'yen web'`)}
echo "c_help-web.exit=$(rc help-web)"
${ok("help-web.text", `has help-web '${CLI_TEXT.helpWeb}' && lacks help-web 'yen sessions'`)}
${ok("help-nope.text", `has help-nope '${CLI_TEXT.helpNope}'`)}
`;
}

const HELP_FORMS: [string, string][] = [
	["help-yen", ""],
	["help-help", "help"],
	["help-long", "--help"],
	["help-short", "-h"],
	["help-commands", "commands"],
];

/** The five help forms give one listing that names each public command of the commands doc. */
function listingChecks(control: boolean, commands: string[]): string {
	const runs = HELP_FORMS.map(
		([n, arg]) => `cli ${n} /dev/null ${control ? "frobnicate" : arg}`,
	).join("\n");
	const exits = HELP_FORMS.map(([n]) => `echo "c_${n}.exit=$(rc ${n})"`).join(
		"\n",
	);
	const same = HELP_FORMS.slice(1)
		.map(([n]) => `cmp -s "$O/help-yen.out" "$O/${n}.out"`)
		.join(" && ");
	return `${heredoc('"$W/commands"', commands.join("\n"), "YEN_COMMANDS")}${runs}
${exits}
${ok("help.same", `[ -s "$O/help-yen.out" ] && ${same}`)}
l=yes
while IFS= read -r c; do perl -e '$c = shift; while (<>) { $f = 1 if index($_, "  $c  ") == 0 } exit !$f' "$c" "$O/help-yen.out" || l=no; done < "$W/commands"
echo "c_help.listed=$l"
`;
}

/** The synthetic report of tests/258, dated today in the clock the CLI reads, in a home given by its resolved path. */
function usageChecks(control: boolean): string {
	const report = control ? '"$W/no-report.json"' : '"$W/report.json"';
	return `HS="$H"
H=$(cd "$H" && pwd -P)
mkdir -p "$H/work"
day=$(env -i PATH="$P" date +%Y-%m-%d)
stamp=$(date -u +%Y-%m-%dT%H:%M:%SZ)
cat > "$W/report.json" <<YEN_REPORT
{
   "day": "$day",
   "folders": [
      { "path": "$H/work", "tokens": 1200 },
      { "path": "$H/work/inner", "tokens": 34 },
      { "path": "$H/workshop", "tokens": 5000000 }
   ],
   "sources": 2,
   "tools": [
      { "limits": [{ "label": "5-hour", "percent": 41.6 }], "name": "Tool One", "tokens": 5001000 },
      { "limits": [], "name": "Tool Two", "tokens": 234 }
   ],
   "total": 5001234,
   "updatedAt": "$stamp"
}

YEN_REPORT
UR=${report}
cli usage /dev/null usage
cli usage-json /dev/null usage --json
(cd "$H/work" && cli usage-here /dev/null usage --here)
UR="$W/report.json"
cli usage-bad /dev/null usage --bogus
UR="$W/no-report.json"
cli usage-missing /dev/null usage
UR=""
H="$HS"
echo "c_usage.exit=$(rc usage)"
${ok("usage.text", `perl -0ne 'exit !(/\\AToday: 5,001,234 tokens\\n/ && /Tool One +5,001,000 +5-hour 42%/ && /Tool Two +234\\n/ && /5,000,000 +~\\/workshop/ && /1,200 +~\\/work\\n/)' "$O/usage.out"`)}
echo "c_usage-json.exit=$(rc usage-json)"
${ok("usage-json.same", `cmp -s "$W/report.json" "$O/usage-json.out"`)}
echo "c_usage-here.exit=$(rc usage-here)"
${ok("usage-here.text", `printf '1,234 tokens today in ~/work\\n' | cmp -s - "$O/usage-here.out"`)}
echo "c_usage-missing.exit=$(rc usage-missing)"
${ok("usage-missing.text", `has usage-missing '${CLI_TEXT.usageMissing}'`)}
echo "c_usage-bad.exit=$(rc usage-bad)"
`;
}

const WEB_LISTEN = `ObjC.import("Foundation");
function run(argv) {
  var out = argv[0], stop = argv[1], name = argv[2];
  var lines = [];
  function save() {
    $.NSString.alloc.initWithUTF8String(lines.join("\\n") + (lines.length ? "\\n" : "")).writeToFileAtomicallyEncodingError(out, true, $.NSUTF8StringEncoding, null);
  }
  ObjC.registerSubclass({
    name: "CLIWebListener",
    methods: {
      "got:": {
        types: ["void", ["id"]],
        implementation: function (n) { lines.push(n.name.js); save(); },
      },
    },
  });
  var l = $.CLIWebListener.alloc.init;
  var center = $.NSDistributedNotificationCenter.defaultCenter;
  center.addObserverSelectorNameObject(l, "got:", name, $());
  center.addObserverSelectorNameObject(l, "got:", name + ".probe", $());
  save();
  var fm = $.NSFileManager.defaultManager;
  var end = Date.now() + parseFloat(argv[3]) * 1000;
  while (!fm.fileExistsAtPath(stop) && Date.now() < end) {
    $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.2));
  }
}`;

const WEB_POST = `ObjC.import("Foundation");
function run(argv) {
  $.NSDistributedNotificationCenter.defaultCenter.postNotificationNameObjectUserInfoDeliverImmediately(argv[0], "", $({ sentinel: "1" }), true);
}`;

const WEB_BAD = [
	"back --target bogus",
	"open --target focused",
	"open --bogus",
	"open https://a.example https://b.example",
	"reload https://a.example",
	"browse",
];

/**
 * With no YEN process the web commands fail before they post, and bad input
 * fails first; a listener of the command's name, which the sentinel proves
 * live, hears no post.
 */
function webChecks(control: boolean, web: string): string {
	const down = ["open", "back", "forward", "reload", "close"]
		.map(
			(a) =>
				`cli web-${a} /dev/null web ${a}
if [ "$(rc web-${a})" = 1 ] && has web-${a} '${CLI_TEXT.webDown}'; then d=$((d+1)); fi`,
		)
		.join("\n");
	const bad = WEB_BAD.map(
		(args, i) => `cli web-bad-${i + 1} /dev/null web ${args}
if [ "$(rc web-bad-${i + 1})" = 2 ]; then b=$((b+1)); fi`,
	).join("\n");
	const sentinel = control ? '"$WN"' : '"$WN.probe"';
	return `WN="${web}"
${heredoc('"$W/web-listen.js"', WEB_LISTEN, "YEN_WEB_LISTEN")}${heredoc('"$W/web-post.js"', WEB_POST, "YEN_WEB_POST")}osascript -l JavaScript "$W/web-listen.js" "$O/web-heard" "$W/web-stop" "$WN" 120 > /dev/null 2>&1 &
LP=$!
n=0; while [ ! -f "$O/web-heard" ] && [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done
d=0; b=0
${down}
cli web-script /dev/null web open 'javascript:alert(1)'
${bad}
cli web-help /dev/null web --help
osascript -l JavaScript "$W/web-post.js" ${sentinel} > /dev/null 2>&1 || true
n=0; while [ ! -s "$O/web-heard" ] && [ $n -lt 50 ]; do sleep 0.1; n=$((n+1)); done
sleep 1
: > "$W/web-stop"
wait "$LP" || true
echo "c_web-down.count=$d"
echo "c_web-script.exit=$(rc web-script)"
echo "c_web-bad.count=$b"
echo "c_web-help.exit=$(rc web-help)"
${ok("web-help.text", `has web-help '${CLI_TEXT.helpWeb}'`)}
echo "c_web.posted=$(grep -cxF -- "$WN" "$O/web-heard" || true)"
echo "c_web.sentinel=$(grep -cxF -- "$WN.probe" "$O/web-heard" || true)"
`;
}

/**
 * The ssh stand-in. Its folder's name is its mode: `ok` records argv and
 * stdin and answers a listing with the porcelain header; `strip` records the
 * argv without ForwardAgent=no; `pw` is a peer that offers only a password:
 * like ssh it never prompts under BatchMode, and otherwise prompts once and
 * reads the answer from its stdin. Nothing connects anywhere.
 */
const FAKE_SSH = `#!/bin/bash
d=\${0%/*}
mode=\${d##*/}
k=attach
for a in "$@"; do [ "$a" = BatchMode=yes ] && k=list; done
for a in "$@"; do [ "$mode" = ssh-strip ] && [ "$a" = ForwardAgent=no ] && continue; printf '%s\\n' "$a"; done > "$d/$k.argv"
if [ "$mode" = ssh-pw ]; then
  if [ "$k" = list ]; then echo no > "$d/$k.prompted"; ans=$(cat); else printf 'peer password: ' >&2; echo yes > "$d/$k.prompted"; IFS= read -r ans || true; fi
  printf '%s' "$ans" > "$d/$k.read"
  echo 'Permission denied (publickey,password).' >&2
  exit 255
fi
cat > "$d/$k.stdin"
if [ "$k" = list ]; then printf 'yen-sessions\\t1\\n'; fi
exit 0`;

/** Exit 0 when an argv file holds every fixed option of tests/176 and no host-key override; a listing also has BatchMode, an attach a tty and no BatchMode. */
const SSH_OPTIONS_PL = `my ($file, $kind) = @ARGV;
open(my $f, "<", $file) or exit 1;
chomp(my @a = <$f>);
my (%o, $dash);
for (my $i = 0; $i < @a; $i++) {
  if ($a[$i] eq "--") { $dash = $i; last }
  if ($a[$i] eq "-o") { my ($k, $v) = split /=/, $a[$i + 1], 2; $o{$k} = $v; $i++ }
}
exit 1 unless defined $dash && @a == $dash + 3 && $a[$dash + 1] eq "peer";
my %fixed = (RemoteCommand => "none", ConnectTimeout => "10", ServerAliveInterval => "10", ServerAliveCountMax => "3", ControlMaster => "no", ControlPath => "none", ForwardAgent => "no", ForwardX11 => "no", ClearAllForwardings => "yes");
for (keys %fixed) { exit 1 unless defined $o{$_} && $o{$_} eq $fixed{$_} }
for (qw(StrictHostKeyChecking UserKnownHostsFile GlobalKnownHostsFile UpdateHostKeys CheckHostIP)) { exit 1 if exists $o{$_} }
if ($kind eq "list") { exit 1 unless ($o{BatchMode} // "") eq "yes" }
else { exit 1 if exists $o{BatchMode}; exit 1 unless grep { $_ eq "-t" } @a[0 .. $dash] }
exit 0`;

const SESSION_ID = "9C1D2E3F-4A5B-4C6D-8E7F-0A1B2C3D4E5F";
const ANSWER = "pv-answer-7f3e";

/**
 * The privacy facts (`CLI_PRIVACY_ROWS`): the ssh options of every
 * connection, a peer that offers only a password, and the listing helper's
 * digest check. Every `--host` call goes to the ssh stand-in; the listing
 * helper's session folder is short, under /tmp, so its socket path fits.
 */
function privacyChecks(control: boolean): string {
	const opts = control ? "ssh-strip" : "ssh-ok";
	const pw = control ? "ssh-ok" : "ssh-pw";
	return `mkdir -p "$W/ssh-ok" "$W/ssh-strip" "$W/ssh-pw"
${heredoc('"$W/ssh-ok/ssh"', FAKE_SSH, "YEN_FAKE_SSH")}cp "$W/ssh-ok/ssh" "$W/ssh-strip/ssh"
cp "$W/ssh-ok/ssh" "$W/ssh-pw/ssh"
chmod 755 "$W/ssh-ok/ssh" "$W/ssh-strip/ssh" "$W/ssh-pw/ssh"
${heredoc('"$W/ssh-options.pl"', SSH_OPTIONS_PL, "YEN_SSH_OPTIONS")}printf 'typed\\n' > "$W/typed"
printf '%s\\n' '${ANSWER}' > "$W/answer"
SB="$W/${opts}/ssh" cli ssh-list "$W/typed" sessions list --porcelain --host peer
SB="$W/${opts}/ssh" cli ssh-attach "$W/typed" sessions attach --host peer ${SESSION_ID}
SB=""
echo "c_ssh-list.exit=$(rc ssh-list)"
${ok("ssh-list.options", `perl "$W/ssh-options.pl" "$W/${opts}/list.argv" list`)}
if [ -f "$W/${opts}/list.stdin" ] && [ ! -s "$W/${opts}/list.stdin" ]; then echo "c_ssh-list.stdin=empty"; else echo "c_ssh-list.stdin=other"; fi
echo "c_ssh-attach.exit=$(rc ssh-attach)"
${ok("ssh-attach.options", `perl "$W/ssh-options.pl" "$W/${opts}/attach.argv" attach`)}
${ok("ssh-attach.stdin", `printf 'typed\\n' | cmp -s - "$W/${opts}/attach.stdin"`)}
SB="$W/${pw}/ssh" cli pw-list "$W/answer" sessions list --porcelain --host peer
SB="$W/${pw}/ssh" cli pw-attach "$W/answer" sessions attach --host peer ${SESSION_ID}
SB=""
echo "c_pw-list.exit=$(rc pw-list)"
echo "c_pw-list.prompted=$(cat "$W/${pw}/list.prompted" 2> /dev/null || echo none)"
if [ -f "$W/${pw}/list.read" ] && [ ! -s "$W/${pw}/list.read" ]; then echo "c_pw-list.read=none"; else echo "c_pw-list.read=other"; fi
echo "c_pw-attach.exit=$(rc pw-attach)"
${ok("pw-attach.prompted", `[ "$(cat "$W/${pw}/attach.prompted" 2> /dev/null)" = yes ]`)}
${ok("pw-attach.read", `[ "$(cat "$W/${pw}/attach.read" 2> /dev/null)" = '${ANSWER}' ]`)}
if grep -rqF -- '${ANSWER}' "$H" 2> /dev/null; then echo "c_pw.stored=yes"; else echo "c_pw.stored=no"; fi
SD=$(mktemp -d /tmp/yen-pv.XXXXXX)
mkdir "$SD/bin"
printf '#!/bin/sh\\n: > "%s/digest-ran"\\n' "$W" > "$W/zmx-copy"
chmod 755 "$W/zmx-copy"
hex=$(shasum -a 256 < "$W/zmx-copy" | cut -c1-16)
cp "$W/zmx-copy" "$SD/bin/zmx-$hex"
${
	control
		? ""
		: `printf '# changed after naming\\n' >> "$SD/bin/zmx-$hex"
`
}printf '%s' "$SD/bin/zmx-$hex" > "$SD/${SESSION_ID}.zmx"
perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $ARGV[0], Listen => 1) or exit 1' "$SD/${SESSION_ID}"
rc=0
env -i HOME="$H" PATH=/usr/bin:/bin:/usr/sbin:/sbin /bin/bash "$R/lib/list-pane-sessions.sh" "$SD" "$B/zmx" > "$O/digest.out" 2>&1 || rc=$?
echo "c_digest.exit=$rc"
listed=$(sed -n 's/^name=${SESSION_ID}	err=\\([A-Za-z]*\\)$/\\1/p' "$O/digest.out" | head -1)
echo "c_digest.listed=\${listed:-none}"
if [ -e "$W/digest-ran" ]; then echo "c_digest.ran=yes"; else echo "c_digest.ran=no"; fi
find "$SD" -depth -delete
`;
}

/** A stand-in zmx: it writes the ZMX_DIR_MODE it was given to `dm-<subcommand>` beside its own `bin/`. */
const DIR_MODE_STUB = `#!/bin/sh
printf '%s\\n' "\${ZMX_DIR_MODE:-none}" > "\${0%/bin/*}/dm-$1"`;

/**
 * The CLI half of EPV-session-dir-modes (`CLI_JOINT_ROWS`): a synthetic
 * session whose record names a digest-named stand-in zmx, so the CLI's list
 * (through the listing helper), attach and kill each run it, and each call
 * writes the mode it was given. The session folder is short, under /tmp, so
 * its socket path fits. The control runs the stand-in without the CLI, so the
 * check sees a missing value.
 */
function dirModeChecks(control: boolean): string {
	const calls = control
		? `for s in ls attach kill; do env -i PATH=/usr/bin:/bin "$DM/bin/zmx-$hex" "$s" ${SESSION_ID} || true; done
`
		: `SS="$DM" cli dm-list /dev/null sessions list --porcelain
SS="$DM" cli dm-attach /dev/null sessions attach ${SESSION_ID}
SS="$DM" cli dm-kill /dev/null sessions kill ${SESSION_ID}
SS=""
`;
	return `DM=$(mktemp -d /tmp/yen-dm.XXXXXX)
mkdir "$DM/bin"
${heredoc('"$W/zmx-dm"', DIR_MODE_STUB, "YEN_DM_STUB")}hex=$(shasum -a 256 < "$W/zmx-dm" | cut -c1-16)
cp "$W/zmx-dm" "$DM/bin/zmx-$hex"
chmod 755 "$DM/bin/zmx-$hex"
printf '%s' "$DM/bin/zmx-$hex" > "$DM/${SESSION_ID}.zmx"
perl -MIO::Socket::UNIX -e 'IO::Socket::UNIX->new(Type => SOCK_STREAM(), Local => $ARGV[0], Listen => 1) or exit 1' "$DM/${SESSION_ID}"
${calls}echo "c_dirmode.list=$(cat "$DM/dm-ls" 2> /dev/null || echo none)"
echo "c_dirmode.attach=$(cat "$DM/dm-attach" 2> /dev/null || echo none)"
echo "c_dirmode.kill=$(cat "$DM/dm-kill" 2> /dev/null || echo none)"
find "$DM" -depth -delete
`;
}

const CONFIG_FORMS = [
	["config"],
	["settings"],
	["prefs"],
	["preferences"],
	["config", "--help"],
	["config", "-h"],
];

function configChecks(control: boolean): string {
	const forms = CONFIG_FORMS.map((form, i) => {
		const args = control ? [form[0], "bogus"] : form;
		return `cli config-${i + 1} /dev/null ${args.join(" ")}
if [ "$(rc config-${i + 1})" = 0 ] && has config-${i + 1} '${CLI_TEXT.settings}' && has config-${i + 1} "$D/config.yen"; then forms=$((forms+1)); fi`;
	}).join("\n");
	const [first, second] = control ? ["y", "n"] : ["n", "y"];
	return `D="$H/Library/Application Support/${DOMAIN}"
forms=0
${forms}
echo "c_config.forms=$forms"
cli config-bogus /dev/null config${control ? "" : " bogus"}
echo "c_config-bogus.exit=$(rc config-bogus)"
${ok("config-bogus.text", `has config-bogus '${CLI_TEXT.configUsage}'`)}
mkdir -p "$D"
printf 'font-size = 13\\n' > "$D/config.yen"
env -i HOME="$H" PATH="$P" "$DEFAULTS" write ${DOMAIN} ${SENTINEL} -string kept
d0=$(env -i HOME="$H" PATH="$P" "$DEFAULTS" read ${DOMAIN} 2> /dev/null | shasum -a 256 || true)
printf n > "$W/answer-n"
printf y > "$W/answer-y"
cli reset-1 "$W/answer-${first}" config reset
${ok("reset-n.text", `has reset-1 '${CLI_TEXT.cancelled}'`)}
${ok("reset-n.kept", `[ -f "$D/config.yen" ]`)}
cli reset-2 "$W/answer-${second}" config reset
${ok("reset-y.removed", `[ ! -e "$D/config.yen" ]`)}
k=$(env -i HOME="$H" PATH="$P" "$DEFAULTS" read ${DOMAIN} ${SENTINEL} 2> /dev/null || true)
d1=$(env -i HOME="$H" PATH="$P" "$DEFAULTS" read ${DOMAIN} 2> /dev/null | shasum -a 256 || true)
${ok("reset-y.defaults-kept", `[ "$k" = kept ] && [ "$d0" = "$d1" ]`)}
${ok("reset-y.reload-tried", `grep -qx 'reload|' "$O/reset-2.log" 2> /dev/null`)}
cli reset-none /dev/null config reset
echo "c_reset-none.exit=$(rc reset-none)"
${ok("reset-none.text", `has reset-none '${CLI_TEXT.noFile}'`)}
env -i HOME="$H" PATH="$P" "$DEFAULTS" delete ${DOMAIN} ${SENTINEL} > /dev/null 2>&1 || true
`;
}

function suggestChecks(control: boolean, builtins: string): string {
	const baseline = control ? builtins.replace(/ [^ ]+\)$/, ")") : builtins;
	return `cli suggest-sess /dev/null suggest ${control ? "frobnicate" : "sess"}
echo "c_suggest-sess.out=$(word suggest-sess)"
echo "c_suggest-sess.exit=$(rc suggest-sess)"
silent=0; i=0
for w in sesions -x a/b ${"s".repeat(40)}; do
  i=$((i+1))
  cli suggest-other-$i /dev/null suggest "$w"
  if [ "$(rc suggest-other-$i)" = 0 ] && [ ! -s "$O/suggest-other-$i.out" ]; then silent=$((silent+1)); fi
done
echo "c_suggest-other.silent=$silent"
cli help-all /dev/null help
${ok("help.no-suggest", "lacks help-all suggest")}
got=$(grep -E '^[[:space:]]*commands\\+=\\(help ' "$Y" | sed 's/^[[:space:]]*//' || true)
${ok("builtins.same", `[ "$got" = '${baseline}' ]`)}
`;
}

function paneChecks(control: boolean): string {
	const [cwd, missing] = control
		? ['"$W/missing"', '"$W/link/dir"']
		: ['"$W/link/dir"', '"$W/missing"'];
	return `mkdir -p "$W/real/dir"
ln -s "$W/real" "$W/link"
want=$(cd "$W/real/dir" && pwd -P)
SID="${SURFACE}"
cli pane-cwd /dev/null pane cwd ${cwd} --dry-run
cli pane-missing /dev/null pane cwd ${missing} --dry-run
cli pane-clear /dev/null pane cwd --clear --dry-run
cli pane-mixed /dev/null pane ${control ? "--help" : "cwd /tmp --clear"}
cli pane-unknown /dev/null pane ${control ? "--help" : "frob"}
cli pane-help /dev/null pane --help
SID=""
printf '{"schema_version":"1","surface_id":"%s","directory":"%s"}\\n' "${SURFACE}" "$want" > "$W/e-pane-cwd"
printf '{"schema_version":"1","surface_id":"%s","directory":""}\\n' "${SURFACE}" > "$W/e-pane-clear"
echo "c_pane-cwd.exit=$(rc pane-cwd)"
${ok("pane-cwd.report", `cmp -s "$W/e-pane-cwd" "$O/pane-cwd.out"`)}
echo "c_pane-missing.exit=$(rc pane-missing)"
${ok("pane-missing.text", `has pane-missing '${CLI_TEXT.notDirectory}'`)}
echo "c_pane-clear.exit=$(rc pane-clear)"
${ok("pane-clear.report", `cmp -s "$W/e-pane-clear" "$O/pane-clear.out"`)}
echo "c_pane-mixed.exit=$(rc pane-mixed)"
${ok("pane-mixed.text", `has pane-mixed "${CLI_TEXT.paneUsage}"`)}
echo "c_pane-unknown.exit=$(rc pane-unknown)"
${ok("pane-unknown.text", `has pane-unknown "${CLI_TEXT.paneUsage}"`)}
echo "c_pane-help.exit=$(rc pane-help)"
`;
}

/**
 * The checks alone, for a place: the guest's installed app, or a folder of the
 * app's shape on the desk. Each check's control input is fixed in the plan's
 * `CONTROL_FAILS.cli` comment.
 */
export function cliContractsBody(
	control: boolean,
	builtins: string,
	at: CliPlace,
	commands: string[],
): string {
	const { web = WEB_COMMAND, ...paths } = at;
	for (const [what, v] of Object.entries(paths))
		need(/^\/[A-Za-z0-9._/-]+$/.test(v), what);
	need(/^[A-Za-z0-9.-]+$/.test(web), "notification name");
	for (const c of commands)
		need(/^[a-z]+( [a-z]+)?( \([a-z]+(, [a-z]+)*\))?$/.test(c), "command");
	need(SAFE.test(builtins) && !builtins.includes("'"), "baseline line");
	return `set -e
R="${at.app}/Contents/Resources"
B="${at.app}/Contents/Resources/bin"
Y="${at.app}/Contents/Resources/bin/yen"
W="${at.dir}"
DEFAULTS="${at.defaults}"
test -x "$Y"
${SETUP}${initChecks(control)}${wrapperChecks(control)}${toolChecks(control)}${copyChecks(control)}${helpChecks(control)}${listingChecks(control, commands)}${usageChecks(control)}${webChecks(control, web)}${privacyChecks(control)}${dirModeChecks(control)}${configChecks(control)}${suggestChecks(control, builtins)}${paneChecks(control)}`;
}

/** The guest step: the bundle in place, the checks against the installed app, and the marker. */
export function cliContractsScript(
	control: boolean,
	builtins: string,
	commands: string[],
): string {
	return `set -e
${IN_PLACE_UNLAUNCHED}
${cliContractsBody(control, builtins, GUEST, commands)}echo "marker=se-cli-contracts"
`;
}
