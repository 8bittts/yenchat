// The guest side of the CLI contract runs (`_docs/16-rebuild.md` → Session
// contracts and faults in the guest): the installed candidate's own `bin/yen`
// and shell integration, run from a synthetic home with stand-ins on PATH and
// no app running. Each check prints one `c_<label>=<value>` marker; the labels
// and the values they must give are `CLI_FACTS` in the plan. No key, mouse or
// clipboard event is sent, and no app is started or asked.

import { APP_PATH } from "./guest-run";
import { IN_PLACE_UNLAUNCHED, SE_DIR } from "./guest-sessions";
import { CLI_WRAPPERS } from "./guest-sessions-plan";

/** The texts the checks look for, from the ECA rows and the reference tests they cite. */
export const CLI_TEXT = {
	pathLine: `export PATH="${APP_PATH}/Contents/Resources/bin:$PATH"`,
	fishLine: `fish_add_path ${APP_PATH}/Contents/Resources/bin`,
	tcsh: "Unknown shell: tcsh\nSupported: zsh, bash, fish\n",
	notFound: "browse: YEN CLI not found",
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
} as const;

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
PP=""; SID=""; CL=""
${heredoc(
	'"$S/yen"',
	`#!/bin/sh
l=""; for a in "$@"; do l="$l$a|"; done
printf '%s\\n' "$l" >> "\${YEN_STUB_LOG:-/dev/null}"`,
	"YEN_CLI_STUB",
)}for n in browse files fm; do printf '#!/bin/sh\\necho FAKE\\n' > "$F/$n"; done
for n in fastfetch btop; do printf '#!/bin/sh\\ntouch "%s/path-copy-ran"\\necho FAKE\\n' "$W" > "$F/$n"; done
chmod 755 "$S/yen" "$F/browse" "$F/files" "$F/fm" "$F/fastfetch" "$F/btop"
cli() {
  _n=$1; _i=$2; shift 2
  rc=0
  env -i HOME="$H" PATH="\${PP:-$P}" NODE_ENV=test YEN_STUB_LOG="$O/$_n.log" \${SID:+YEN_SURFACE_ID=$SID} perl -e 'alarm 30; exec @ARGV or exit 127' "$Y" "$@" < "$_i" > "$O/$_n.out" 2>&1 || rc=$?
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

/** One wrapper case: a shell file that sources `source` (none in the control) and calls the three names. Only the wrappers' calls are compared: the bash integration also asks `yen ide detect` for its automatic context. */
function wrapperCase(
	name: string,
	shell: "zsh" | "bash",
	source: string,
	control: boolean,
	afterSource = "",
): string {
	const file = `"$W/w-${name}.sh"`;
	const run =
		shell === "zsh"
			? `/bin/zsh -f ${file}`
			: `/bin/bash --noprofile --norc -ic ". '$W/w-${name}.sh'"`;
	return `cat > ${file} <<EOF_W
YEN_BIN_DIR='$S'
export YEN_STUB_LOG='$O/${name}.log'
${control ? "" : `. '${source}'\n${afterSource}`}browse a 'b c'
files a 'b c'
fm a 'b c'
EOF_W
env -i HOME="$H" PATH="$F:/usr/bin:/bin" ${run} < /dev/null > "$O/${name}.out" 2>&1 || true
${ok(`${name}.calls`, `grep "^browse|" "$O/${name}.log" 2> /dev/null | cmp -s "$W/e-calls" -`)}
`;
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
${unsetCase("zsh-unset", "zsh", zsh, control)}${unsetCase("bash-unset", "bash", bash, control)}`;
}

function toolChecks(control: boolean): string {
	return `${
		control
			? `cp -R "$R/lib" "$R/commands" "$C/"
for t in fastfetch btop; do printf '#!/bin/sh\\necho stand-in\\n' > "$C/bin/$t"; chmod 755 "$C/bin/$t"; done
CL="$C/lib"
`
			: ""
	}for t in fastfetch btop; do
  rc=0
  env -i HOME="$H" PATH="$P" NODE_ENV=test SHELLOPTS=xtrace \${CL:+YEN_LIB=$CL} perl -e 'alarm 30; exec @ARGV or exit 127' "$Y" "$t" --version < /dev/null > "$O/$t.out" 2> "$O/$t.trace" || rc=$?
  echo "c_$t.exit=$rc"
  ran=$(awk '$1 ~ /^[+]+$/ && $2 == "exec" { p = $3 } END { print p }' "$O/$t.trace")
  if [ "$ran" = "$B/$t" ]; then echo "c_$t.bundled=yes"; else echo "c_$t.bundled=no"; fi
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
): string {
	for (const [what, v] of Object.entries(at))
		need(/^\/[A-Za-z0-9._/-]+$/.test(v), what);
	need(SAFE.test(builtins) && !builtins.includes("'"), "baseline line");
	return `set -e
R="${at.app}/Contents/Resources"
B="${at.app}/Contents/Resources/bin"
Y="${at.app}/Contents/Resources/bin/yen"
W="${at.dir}"
DEFAULTS="${at.defaults}"
test -x "$Y"
${SETUP}${initChecks(control)}${wrapperChecks(control)}${toolChecks(control)}${helpChecks(control)}${configChecks(control)}${suggestChecks(control, builtins)}${paneChecks(control)}`;
}

/** The guest step: the bundle in place, the checks against the installed app, and the marker. */
export function cliContractsScript(control: boolean, builtins: string): string {
	return `set -e
${IN_PLACE_UNLAUNCHED}
${cliContractsBody(control, builtins, GUEST)}echo "marker=se-cli-contracts"
`;
}
