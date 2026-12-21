// The pane contracts of the candidate in a disposable guest clone
// (`_docs/16-rebuild.md` → Session contracts and faults in the guest, the ECA
// rows that need a pane of a running app): one clone per run, a verify copy
// (com.yenchat.yenverify) pushed as in 102-guest-runtime-capture.ts, persistent
// sessions off, and five launches (`LAUNCHES`): three that differ only in
// `shell-integration-features`, the privacy launch, and the resources launch,
// whose config sets the pane's environment. Each pane is opened through LaunchServices in
// its own folder; its `.zshrc` feeds the folder's lines to the line editor one
// prompt at a time (`zle-line-init`), so each line runs as a typed command with
// a real prompt between lines. No key, mouse or clipboard event is sent, no
// dialog is answered, and the copy ends by SIGTERM to its recorded pid.
//
// Each check prints one `p_<label>=<value>` marker; `PANE_FACTS` holds the
// value each label must give. A control run changes one input of each fact,
// so every fact must fail there.

import { RUN_DIR } from "./guest-run";

export const PC_DIR = `${RUN_DIR}/pc`;
export const PC_APP = `${PC_DIR}/apps/YENVerify.app`;
export const PC_DOMAIN = "com.yenchat.yenverify";
export const PC_RECORDS = "rebuild/guest/pane-contracts";
/** The key with which the copy keeps persistent sessions; every launch sets it off. */
export const SESSIONS_KEY = "com.yenchat.yen.persistentSessions";

export const PC_RUNS: Record<string, { control: boolean }> = {
	"pc-candidate": { control: false },
	"pc-control": { control: true },
};

/** The run's own judgment of the hook's directory: the path the shell gave, or its resolved form, and nothing else. */
export const HOOK_DIRS = ["/tmp", "/private/tmp"] as const;
export const RETIRED_TEXT =
	"retired YEN companion command; use the dedicated app or current workflow instead";

export interface Expect {
	label: string;
	expect: string | readonly string[];
}
const eq = (label: string, expect: string): Expect => ({ label, expect });
const yes = (label: string) => eq(label, "yes");
const exit = (label: string, code: number) => eq(`${label}.exit`, String(code));

/** The checks each fact reads, one fact per ECA row (`ECA-<fact>`), with the value each must give. */
export const PANE_FACTS: Record<string, Expect[]> = {
	version: [eq("version.cli", "3"), yes("version.env"), yes("version.term")],
	"pane-hook": [
		exit("hook", 0),
		eq("hook.reports", "1"),
		eq("hook.surface", "same"),
		{ label: "hook.directory", expect: HOOK_DIRS },
		exit("hook-rel", 1),
		yes("hook-rel.text"),
		exit("hook-json", 1),
		yes("hook-json.text"),
		exit("hook-outside", 0),
		yes("hook-outside.quiet"),
	],
	"wrapper-bios": [
		yes("bios.function"),
		yes("bios.calls"),
		yes("bios.fake-unused"),
	],
	"retired-commands": [
		eq("retired.zsh", "4"),
		yes("system.zsh"),
		eq("retired.bash", "4"),
		yes("system.bash"),
	],
	"yenide-yenwhy": [yes("yenide.calls"), yes("alias.kept")],
	"feature-ssh-env": [
		eq("main.ssh-function", "no"),
		yes("sshenv.argv"),
		eq("sshenv.term", "xterm-256color"),
	],
	"feature-ssh-terminfo": [
		eq("ti-miss.installs", "1"),
		eq("ti-miss.term", "xterm-yen"),
		yes("ti-miss.cached"),
		yes("ti-miss.cleaned"),
		eq("ti-hit.installs", "0"),
		eq("ti-hit.term", "xterm-yen"),
		yes("ti-notic.warning"),
		eq("ti-notic.term", "xterm-256color"),
	],
	"ide-auto-context": [
		yes("ide.inside"),
		yes("ide.outside"),
		yes("ide.on-detected"),
		eq("ide.off-detects", "0"),
	],
	"ide-auto-history-env": [
		eq("hist.default", "0"),
		yes("hist.recorded"),
		yes("hist.unset"),
		yes("hist.last"),
	],
	"ide-cleanup-on-exit": [
		yes("exit.running"),
		yes("exit.ended"),
		eq("exit.left", "0"),
	],
	"resources-dir-only": [yes("res.synthetic"), yes("res.path-unused")],
	"resources-missing": [
		yes("res-missing.no-app"),
		exit("res-missing", 1),
		yes("res-missing.text"),
		eq("res-missing.solutions", "3"),
	],
	"token-sources": [
		yes("token.report"),
		eq("token.total", "1234"),
		eq("token.dir-mode", "700"),
		eq("token.file-mode", "600"),
		eq("token.text", "absent"),
		eq("token.remote", "0"),
		yes("token.sampled"),
	],
	"clipboard-deny": [yes("clip.ran"), eq("clip.data", "none")],
};

/**
 * The facts whose row is not `ECA-<fact>`: the token fact judges its EPV row,
 * and the clipboard fact has no row (the deny half of OSC 52; the ask half
 * waits for a person), so it stays in the record only.
 */
export const PANE_OTHER_ROWS: Record<string, string | null> = {
	"token-sources": "EPV-token-sources",
	"clipboard-deny": null,
};
export const PANE_LABELS = new Set(
	Object.values(PANE_FACTS).flatMap((c) => c.map((x) => x.label)),
);

/**
 * The five launches: the panes each opens, in order, its shell features (none
 * keeps the copy's default), whether it is the privacy launch, which turns
 * Show Token Usage on with synthetic records and sets `clipboard-read`, and
 * whether it is the resources launch, whose config sets YEN_RESOURCES_DIR and
 * PATH for every pane before the shell starts. The resources launch comes
 * last, so the numbers of the others stay as they were.
 */
export const LAUNCHES: {
	panes: string[];
	features: string | null;
	privacy?: boolean;
	resources?: boolean;
}[] = [
	{ panes: ["main", "alias", "ide", "hist", "exit"], features: null },
	{ panes: ["sshenv"], features: "ssh-env" },
	{ panes: ["sshti"], features: "ssh-terminfo" },
	{ panes: ["clip"], features: null, privacy: true },
	{ panes: ["res"], features: null, resources: true },
];

/** The text of the synthetic record that the token report must never hold; the control puts it in the record's folder. */
const RECORD_TEXT = "pv-record-text-5c1a";
const CLIP_FIXTURE = "pv-clip-fixture-3b9d";
const TOKEN_KEY = "com.yenchat.yen.showTokenUsage";

/** Ask the terminal for the clipboard by OSC 52 and print what comes back within 5 s; the terminal mode is restored after. */
export const OSC52_PL = `use IO::Select;
open(my $t, "+<", "/dev/tty") or exit 1;
my $saved = qx(stty -g < /dev/tty);
chomp $saved;
system("stty raw -echo < /dev/tty") == 0 or exit 1;
syswrite($t, "\\e]52;c;?\\a");
my $s = IO::Select->new($t);
my $buf = "";
my $end = time + 5;
while (time < $end) {
  last unless $s->can_read(2);
  my $n = sysread($t, my $c, 4096);
  last unless $n;
  $buf .= $c;
  last if $buf =~ /\\e\\]52;[^\\a\\e]*(?:\\a|\\e\\\\)/;
}
system("stty $saved < /dev/tty");
print $buf;
exit 0;`;

/** Read an OSC 52 reply: `none` without clipboard data, `fixture` for the control's fixture, `other` for any other data. */
export const OSC52_DATA_PL = `use MIME::Base64;
my $out = "none";
if (open(my $f, "<", $ARGV[0])) {
  local $/;
  my $t = <$f> // "";
  while ($t =~ /\\e\\]52;[a-z]*;([A-Za-z0-9+\\/=]*)(?:\\a|\\e\\\\)/g) {
    my $v = decode_base64($1);
    next if $v eq "";
    $out = $v eq "${CLIP_FIXTURE}" ? "fixture" : "other";
    last;
  }
}
print "$out\\n";`;

const P = PC_DIR;
const LABEL = /^[a-z][a-z0-9-]{0,20}$/;
function need(ok: boolean, what: string): void {
	if (!ok) throw new Error(`unsafe ${what}`);
}

// ---- the files ----

/** `.zshenv`: the folder's own environment before the integration reads it. The control sets none of it. */
export function zshEnv(control: boolean): string {
	return `export PC="${P}"
case "\${PWD##*/}" in
${
	control
		? ""
		: `  alias) alias '??'='print user-alias' ;;
  ide|exit) export YEN_IDE_AUTO_CONTEXT=1 ;;
`
}esac
`;
}

/**
 * `.zshrc`: two helpers that write markers, and a precmd that installs the
 * feeder ahead of any other \`zle-line-init\` before each prompt. The feeder
 * keeps the IDE's last command and status of the line before, then accepts
 * the folder's next line.
 */
export const ZSHRC = `_pc_label=\${PWD:t}
_pc_out="$PC/out/$_pc_label"
_pc_n=0
_pc_put() { print -r -- "p_$1=$2" >> "$_pc_out.txt"; }
_pc_ok() { local l=$1; shift; if "$@"; then _pc_put "$l" yes; else _pc_put "$l" no; fi; }
_pc_feed() {
  (( $+widgets[_pc_prior_init] )) && zle _pc_prior_init
  print -r -- "$YEN_IDE_LAST_COMMAND|$YEN_IDE_LAST_STATUS" >> "$_pc_out.env"
  local line
  _pc_n=$(( _pc_n + 1 ))
  line=$(sed -n "\${_pc_n}p" "$PC/job/$_pc_label.lines")
  if [[ -n "$line" ]]; then BUFFER=$line; zle .accept-line; fi
}
_pc_precmd() {
  [[ -f "$PC/job/$_pc_label.lines" ]] || return 0
  if [[ "\${widgets[zle-line-init]}" != "user:_pc_feed" ]]; then
    (( $+widgets[zle-line-init] )) && zle -A zle-line-init _pc_prior_init
    zle -N zle-line-init _pc_feed
  fi
}
typeset -ga precmd_functions
precmd_functions+=(_pc_precmd)
`;

/** The retirement check, in the syntax zsh and bash share: the four stubs' text and status, and the system \`cal\` and \`top\`. */
export const RETIRED_SH = `_pc_retired() {
  n=0
  for c in chat mail email calendar; do
    e=$($c 2>&1 > /dev/null); r=$?
    if [ "$e" = "$c: ${RETIRED_TEXT}" ] && [ "$r" = 127 ]; then n=$((n+1)); fi
  done
  s=yes
  case "$(type cal 2>&1)" in */usr/bin/cal*) ;; *) s=no ;; esac
  case "$(type top 2>&1)" in */usr/bin/top*) ;; *) s=no ;; esac
  echo "p_retired.$1=$n" >> "$PC/out/main.txt"
  echo "p_system.$1=$s" >> "$PC/out/main.txt"
}
`;

/** The bash rcfile of the bash half: the bundled integration, sourced as YEN documents for bash, and the check. */
export const BASHRC = `. "$YEN_RESOURCES_DIR/shell-integration/bash/yen.bash"
. "$PC/bin/retired.sh"
`;

/** Records each agentWorkingDirectory report as \`<surface> <directory>\` while its run loop runs. */
export const LISTEN_JS = `ObjC.import("Foundation");
function run(argv) {
  var out = argv[0];
  var lines = [];
  function save() {
    $.NSString.alloc.initWithUTF8String(lines.join("\\n") + (lines.length ? "\\n" : "")).writeToFileAtomicallyEncodingError(out, true, $.NSUTF8StringEncoding, null);
  }
  ObjC.registerSubclass({
    name: "PCListener",
    methods: {
      "got:": {
        types: ["void", ["id"]],
        implementation: function (n) {
          var u = n.userInfo;
          var s = u.objectForKey("surface_id");
          var d = u.objectForKey("directory");
          lines.push((s ? s.js : "none") + " " + (d ? d.js : "none"));
          save();
        },
      },
    },
  });
  var l = $.PCListener.alloc.init;
  $.NSDistributedNotificationCenter.defaultCenter.addObserverSelectorNameObject(l, "got:", "com.yenchat.yen.agentWorkingDirectory", $());
  save();
  $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(parseFloat(argv[1])));
}
`;

/**
 * The stand-in \`yen\`: records each call as one line in one write, and keeps
 * the ssh host cache. Its \`ide detect\` waits, up to 120 s, while the mark
 * \`<log>.block\` of its own log exists, so only the pane that writes the mark
 * beside its log gets a detect that is still running.
 */
export const STUB_YEN = `#!/bin/sh
l=""; for a in "$@"; do l="$l$a|"; done
printf '%s\\n' "$l" >> "\${YEN_STUB_LOG:-/dev/null}"
if [ "$1 $2" = "ide detect" ]; then
  n=0
  while [ -e "\${YEN_STUB_LOG:-/dev/null}.block" ] && [ $n -lt 600 ]; do sleep 0.2; n=$((n+1)); done
fi
c="${P}/out/ssh-cache"
case "$1" in
  +ssh-cache)
    case "$2" in
      --host=*) grep -qxF "\${2#--host=}" "$c" 2> /dev/null; exit $? ;;
      --add=*) echo "\${2#--add=}" >> "$c"; exit 0 ;;
    esac ;;
esac
exit 0
`;

/** The stand-in \`ssh\`: answers \`-G\`, takes the terminfo install (failing while the tic-missing mark exists), and records each call with TERM. */
export const STUB_SSH = `#!/bin/sh
if [ "$1" = -G ]; then echo "user pc"; echo "hostname $2"; exit 0; fi
case " $* " in
  *ControlMaster=yes*) cat > /dev/null; echo "install|$*" >> "$PC_SSH_LOG"; [ -e "${P}/out/tic-missing" ] && exit 1; exit 0 ;;
esac
echo "run|TERM=$TERM|$*" >> "$PC_SSH_LOG"
exit 0
`;

const marker = (name: string) => `#!/bin/sh\n: > "${P}/out/${name}"\n`;

const lastTerm = (log: string) =>
	`"$(sed -n 's/^run|TERM=\\([^|]*\\)|.*/\\1/p' "$PC/out/${log}" | tail -1)"`;
const hook = (payload: string, out: string, env = "") =>
	`printf '${payload}' | ${env}"$YEN_BIN_DIR/yen" pane cwd --hook > "$PC/out/${out}.out" 2>&1; _pc_put ${out}.exit $?`;
const toStub = (log: string) =>
	`export _pc_bin=$YEN_BIN_DIR YEN_BIN_DIR="$PC/stub" YEN_STUB_LOG="$PC/out/${log}"`;
const fromStub = `export YEN_BIN_DIR=$_pc_bin; unset YEN_STUB_LOG`;
const done = (label: string) => `: > "$PC/out/${label}.done"`;

/** The lines each pane's shell runs, one prompt each; the control changes one input of each fact. */
export function paneLines(label: string, control: boolean): string[] {
	switch (label) {
		case "clip":
			return [
				control ? `printf '${CLIP_FIXTURE}' | pbcopy` : ":",
				'perl "$PC/bin/osc52.pl" > "$PC/out/clip.reply" && _pc_put clip.ran yes || _pc_put clip.ran no',
				'_pc_put clip.data "$(perl "$PC/bin/osc52-data.pl" "$PC/out/clip.reply")"',
				done("clip"),
			];
		case "res":
			// The resources launch's only pane. With YEN_RESOURCES_DIR=$PC/res the
			// bundled .zshenv reads $PC/res/version.json, finds no $PC/res/bin and puts
			// $PC/bin first on PATH, which holds no command these lines run; the
			// integration still loads from the engine's own ZDOTDIR.
			return [
				"sleep 3",
				'_pc_ok res.synthetic test -e "$PC/out/welcome-synthetic"; _pc_ok res.path-unused test ! -e "$PC/out/welcome-path"',
				done("res"),
			];
		case "main":
			return [
				control
					? "V=0.0.0"
					: `V=$(/usr/bin/defaults read "${PC_APP}/Contents/Info" CFBundleShortVersionString)`,
				// The CLI prints `yen <version>`, a blank line and two more lines; the row reads the first.
				'n=0; for a in version --version -v; do o=$("$YEN_BIN_DIR/yen" $a 2>&1) && [[ "${o%%$\'\\n\'*}" == "yen $V" ]] && n=$((n+1)); done; _pc_put version.cli $n',
				'_pc_ok version.env test "$YEN_VERSION" = "$V"; _pc_ok version.term test "$TERM_PROGRAM_VERSION" = "$V"',
				control
					? "unfunction bios chat mail email calendar yenide yenwhy 2> /dev/null; unalias '??' 2> /dev/null"
					: ":",
				'_pc_ok bios.function test "$(whence -w bios)" = "bios: function"',
				'PATH="$PC/fake:$PATH"; ( setopt xtrace; bios --version ) > "$PC/out/bios.out" 2> "$PC/out/bios.trace"; PATH="${PATH#$PC/fake:}"',
				'_pc_ok bios.calls grep -qF -- "$YEN_BIN_DIR/yen bios --version" "$PC/out/bios.trace"; _pc_ok bios.fake-unused test ! -e "$PC/out/fake-bios"',
				'. "$PC/bin/retired.sh"; _pc_retired zsh',
				'/bin/bash --noprofile --rcfile "$PC/bin/bashrc" -i -c "_pc_retired bash" > "$PC/out/bash-retired.out" 2>&1',
				toStub("yenide.log"),
				"yenide doctor",
				"yenwhy",
				"??",
				fromStub,
				`grep -E '^ide[|](doctor|explain)' "$PC/out/yenide.log" > "$PC/out/yenide.calls"; printf 'ide|doctor|\\nide|explain|--last|\\nide|explain|--last|\\n' | cmp -s - "$PC/out/yenide.calls" && _pc_put yenide.calls yes || _pc_put yenide.calls no`,
				'[[ "$(whence -w ssh)" == "ssh: function" ]] && _pc_put main.ssh-function yes || _pc_put main.ssh-function no',
				'osascript -l JavaScript "$PC/bin/listen.js" "$PC/out/reports.txt" 15 > /dev/null 2>&1 &!',
				'_pc_l=$!; while [[ ! -e "$PC/out/reports.txt" ]]; do sleep 0.2; done',
				"cd /tmp",
				control
					? hook('{"new_cwd":"/usr"}', "hook")
					: `printf '{"new_cwd":"%s"}' "$PWD" | "$YEN_BIN_DIR/yen" pane cwd --hook > "$PC/out/hook.out" 2>&1; _pc_put hook.exit $?`,
				hook('{"new_cwd":"rel"}', "hook-rel"),
				hook("not json", "hook-json"),
				hook('{"new_cwd":"/tmp"}', "hook-outside", "env -u YEN_SURFACE_ID "),
				'while kill -0 $_pc_l 2> /dev/null; do sleep 0.5; done; print -r -- "$YEN_SURFACE_ID" > "$PC/out/main.surface"',
				done("main"),
			];
		case "alias":
			return [
				`[[ "$(alias -- '??')" == *"print user-alias"* ]] && _pc_put alias.kept yes || _pc_put alias.kept no`,
				done("alias"),
			];
		case "ide": {
			const detects = `$(cat "$PC/out/ide-stub.log" 2> /dev/null | grep -c '^ide|detect|')`;
			return [
				control ? "export YEN_IDE_AUTO_CONTEXT=0" : ":",
				'cd "$PC/proj"',
				"sleep 3",
				'_pc_ok ide.inside test "${YEN_PROJECT_ROOT:A}" = "${PC:A}/proj"',
				// A folder with no project in or under it and no project above: the CLI names the folder itself.
				'cd "$PC/none"',
				"sleep 3",
				'_pc_ok ide.outside test "${YEN_PROJECT_ROOT:A}" = "${PC:A}/none"',
				// The stub prints nothing, so the root stays $PC/none; neither $PC/proj
				// nor $PC is under it, so each cd below starts a detect while context is on.
				toStub("ide-stub.log"),
				'cd "$PC/proj"',
				"sleep 2",
				'cd "$PC"',
				"sleep 2",
				`n1=${detects}; _pc_ok ide.on-detected test "$n1" -gt 0`,
				"export YEN_IDE_AUTO_CONTEXT=0",
				'cd "$PC/proj"',
				"sleep 2",
				'cd "$PC"',
				"sleep 2",
				`_pc_put ide.off-detects $(( ${detects} - n1 ))`,
				fromStub,
				done("ide"),
			];
		}
		case "hist":
			return [
				`${toStub("hist.log")} YEN_IDE_AUTO_CONTEXT=0${control ? " YEN_IDE_AUTO_HISTORY=1" : ""}`,
				"true",
				`_pc_put hist.default $(cat "$PC/out/hist.log" 2> /dev/null | grep -c '^ide|history|add|')`,
				"export YEN_IDE_AUTO_HISTORY=1",
				"echo one",
				'yen() { "$YEN_BIN_DIR/yen" "$@"; }',
				"yen ide history add x",
				"false",
				"unset YEN_IDE_AUTO_HISTORY",
				"echo two",
				`unfunction yen; ${fromStub}`,
				`_pc_ok hist.recorded eval 'grep -qxF "ide|history|add|echo one|" "$PC/out/hist.log" && grep -qxF "ide|history|add|false|" "$PC/out/hist.log" && ! grep -qF "add|yen ide history add" "$PC/out/hist.log"'`,
				`_pc_ok hist.unset eval '! grep -qF "echo two" "$PC/out/hist.log"'; _pc_ok hist.last grep -qxF "false|1" "$_pc_out.env"`,
				done("hist"),
			];
		case "exit":
			// The stub's detect waits while the mark exists, so the cd into the
			// project leaves a detect running when the shell exits; the control
			// removes the two cleanup hooks first.
			return [
				`${toStub("exit-stub.log")}; : > "$PC/out/exit-stub.log.block"`,
				'cd "$PC/proj"',
				"sleep 1",
				`_pc_ok exit.running eval 'kill -0 "$_YEN_IDE_DETECT_PID" 2> /dev/null && [[ "$(ps -o command= -p "$_YEN_IDE_DETECT_PID")" == *"$PC/stub/yen ide detect"* ]]'`,
				control
					? "zshexit_functions=(${${zshexit_functions:#_yen_ide_cleanup}:#_yen_ide_cleanup_again})"
					: ":",
				`print -r -- $$ > "$PC/out/exit.shell"; ${done("exit")}`,
				"exit",
			];
		case "sshenv":
			return [
				'export PATH="$PC/stub:$PATH" PC_SSH_LOG="$PC/out/sshenv.log"',
				"ssh host-a true",
				'_pc_ok sshenv.argv grep -qF -- "-o SetEnv COLORTERM=truecolor -o SendEnv TERM_PROGRAM TERM_PROGRAM_VERSION host-a true" "$PC/out/sshenv.log"',
				`_pc_put sshenv.term ${lastTerm("sshenv.log")}`,
				done("sshenv"),
			];
		case "sshti": {
			const installs = `$(grep -c '^install|' "$PC/out/sshti.log")`;
			return [
				`${toStub("sshti-yen.log")} PATH="$PC/stub:$PATH" PC_SSH_LOG="$PC/out/sshti.log"`,
				"ssh host-a true",
				`_pc_put ti-miss.installs ${installs}; _pc_put ti-miss.term ${lastTerm("sshti.log")}`,
				`_pc_ok ti-miss.cached grep -qxF pc@host-a "$PC/out/ssh-cache"; _pc_ok ti-miss.cleaned test -z "$(print -l /tmp/yen-ssh-pc.*(N))"`,
				"ssh host-a true",
				`_pc_put ti-hit.installs $(( ${installs} - 1 )); _pc_put ti-hit.term ${lastTerm("sshti.log")}`,
				': > "$PC/out/tic-missing"',
				'ssh host-b true 2> "$PC/out/notic.err"',
				`_pc_ok ti-notic.warning grep -qxF "Warning: Failed to install terminfo." "$PC/out/notic.err"; _pc_put ti-notic.term ${lastTerm("sshti.log")}`,
				done("sshti"),
			];
		}
		default:
			throw new Error(`no pane ${label}`);
	}
}

/** Every file a run writes into its clone, by absolute path. */
export function filesOf(control: boolean): Record<string, string> {
	const panes = LAUNCHES.flatMap((l) => l.panes);
	return {
		"$HOME/.zshenv": zshEnv(control),
		"$HOME/.zshrc": ZSHRC,
		[`${P}/bin/retired.sh`]: RETIRED_SH,
		[`${P}/bin/bashrc`]: BASHRC,
		[`${P}/bin/listen.js`]: LISTEN_JS,
		[`${P}/bin/osc52.pl`]: OSC52_PL,
		[`${P}/bin/osc52-data.pl`]: OSC52_DATA_PL,
		[`${P}/stub/yen`]: STUB_YEN,
		[`${P}/stub/ssh`]: STUB_SSH,
		[`${P}/fake/bios`]: marker("fake-bios"),
		[`${P}/pathres/yen-welcome.sh`]: marker("welcome-path"),
		[`${P}/proj/package.json`]: '{"name":"fixture"}',
		...Object.fromEntries(
			panes.map((l) => [
				`${P}/job/${l}.lines`,
				paneLines(l, control).join("\n"),
			]),
		),
	};
}

// ---- the steps ----

/** Write the files, check each program's syntax, and record that the clone holds no YEN state. */
export function toolsScript(control: boolean): string {
	const files = filesOf(control);
	const writes = Object.entries(files).map(([path, text]) => {
		need(!/^YEN_PC_FILE$/m.test(text), "file text");
		return `cat > "${path}" <<'YEN_PC_FILE'\n${text.replace(/\n$/, "")}\nYEN_PC_FILE`;
	});
	const folders = LAUNCHES.flatMap((l) => l.panes);
	for (const f of folders) need(LABEL.test(f), "folder");
	return `set -e
test ! -e "$HOME/.zshrc"; test ! -e "$HOME/.zshenv"
if ls "$HOME/Library/Preferences" | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; else echo "yen_before=absent"; fi
mkdir -p "${P}/bin" "${P}/job" "${P}/out" "${P}/stub" "${P}/fake" "${P}/pathres" "${P}/proj" "${P}/none" "${P}/apps"
for l in ${folders.join(" ")}; do mkdir -p "${P}/work/$l"; done
${writes.join("\n")}
chmod 755 "${P}"/stub/* "${P}"/fake/* "${P}"/pathres/*
for f in "${P}"/stub/* "${P}"/fake/* "${P}"/pathres/* "${P}/bin/retired.sh"; do /bin/sh -n "$f"; done
/bin/bash -n "${P}/bin/bashrc"
/bin/zsh -n "$HOME/.zshrc"; /bin/zsh -n "$HOME/.zshenv"
for f in "${P}"/job/*.lines; do /bin/zsh -n "$f"; done
osacompile -l JavaScript -o "${P}/out/listen.scpt" "${P}/bin/listen.js"
perl -c "${P}/bin/osc52.pl" 2> /dev/null; perl -c "${P}/bin/osc52-data.pl" 2> /dev/null
echo "files=${writes.length}"
echo "marker=pc-tools"
`;
}

/** Unpack the verify copy, check its signature, and make the synthetic resources folder with a marker welcome script. */
export function appScript(sha: string): string {
	need(/^[0-9a-f]{64}$/.test(sha), "digest");
	return `set -e
cd "${RUN_DIR}"
test "$(shasum -a 256 app.tgz | cut -d' ' -f1)" = "${sha}"
tar -xzf app.tgz -C "${P}/apps"
codesign --verify --deep --strict "${PC_APP}"
echo "verify_id=$(defaults read "${PC_APP}/Contents/Info" CFBundleIdentifier)"
echo "verify_commit=$(defaults read "${PC_APP}/Contents/Info" YENCommit)"
echo "verify_version=$(defaults read "${PC_APP}/Contents/Info" CFBundleShortVersionString)"
echo "verify_exe_sha256=$(shasum -a 256 "${PC_APP}/Contents/MacOS/yenverify" | cut -d' ' -f1)"
ditto "${PC_APP}/Contents/Resources/yen" "${P}/res"
test -f "${P}/res/shell-integration/yen-welcome.sh"
printf '#!/bin/sh\\n: > "%s/out/welcome-synthetic"\\n' "${P}" > "${P}/res/shell-integration/yen-welcome.sh"
echo "marker=pc-app"
`;
}

/** The config of one launch: new windows, no restore, no close question, the launch's features; persistent sessions off. */
export function configLines(n: number, control: boolean): string[] {
	const launch = LAUNCHES[n - 1];
	if (!launch) throw new Error(`no launch ${n}`);
	return [
		"macos-dock-drop-behavior = new-window",
		"window-save-state = never",
		"confirm-close-surface = false",
		...(launch.features && !control
			? [`shell-integration-features = ${launch.features}`]
			: []),
		...(launch.privacy
			? [`clipboard-read = ${control ? "allow" : "deny"}`]
			: []),
		// The bundled .zshenv sources the welcome before the user's .zshenv, so
		// only the engine's environment reaches it; the engine applies config
		// `env` after its own variables. The control keeps the bundle's folder.
		...(launch.resources
			? [
					...(control ? [] : [`env = YEN_RESOURCES_DIR=${P}/res`]),
					`env = PATH=${P}/pathres:/usr/bin:/bin:/usr/sbin:/sbin`,
				]
			: []),
	];
}

/** The synthetic Claude Code record of the privacy launch, dated now; the control names a folder that carries the record's text. */
function tokenRecord(control: boolean): string {
	const cwd = control ? `/tmp/${RECORD_TEXT}` : "/tmp/pv-token";
	return `mkdir -p "$HOME/.claude/projects/-tmp-pv-token"
ts=$(date -u +%Y-%m-%dT%H:%M:%SZ)
printf '{"type":"assistant","requestId":"req_pv1","timestamp":"%s","cwd":"${cwd}","sessionId":"pv-session","message":{"model":"pv-model","id":"msg_pv1","usage":{"input_tokens":1000,"output_tokens":234},"content":[{"type":"text","text":"${RECORD_TEXT}"}]}}\\n' "$ts" > "$HOME/.claude/projects/-tmp-pv-token/pv-session.jsonl"
`;
}

/**
 * The privacy launch's token report: for at least 30 s and up to 90 s, sample
 * the copy's internet sockets every 0.5 s and wait for the report; then read
 * its total, the folder and file modes, and whether it holds the record's
 * text. Only counts leave the guest.
 */
export function tokenScript(n: number): string {
	return `pid=$(cat "${P}/out/app-pid-${n}")
R="$HOME/.local/state/yen/token-usage.json"
: > "${P}/out/token-remote.lst"
k=0
while [ $k -lt 180 ]; do
  lsof -a -p "$pid" -i -n -P -F n 2> /dev/null | grep -- '->' | grep -vE -- '->(127\\.|\\[::1\\])' >> "${P}/out/token-remote.lst" || true
  k=$((k+1))
  if [ -s "$R" ] && [ $k -ge 60 ]; then break; fi
  sleep 0.5
done
if [ $k -ge 60 ]; then echo "p_token.sampled=yes"; else echo "p_token.sampled=no"; fi
echo "p_token.remote=$(sort -u "${P}/out/token-remote.lst" | grep -c . || true)"
if [ -s "$R" ]; then echo "p_token.report=yes"; else echo "p_token.report=no"; fi
echo "p_token.total=$(perl -MJSON::PP -0777 -ne 'my $j = eval { decode_json($_) }; print defined $j && defined $j->{total} ? $j->{total} : "none"' "$R" 2> /dev/null || echo none)"
echo "p_token.dir-mode=$(stat -f %Lp "$HOME/.local/state/yen" 2> /dev/null || echo none)"
echo "p_token.file-mode=$(stat -f %Lp "$R" 2> /dev/null || echo none)"
if grep -qF -- '${RECORD_TEXT}' "$R" 2> /dev/null; then echo "p_token.text=present"; else echo "p_token.text=absent"; fi
echo "marker=pc-token"
`;
}

/** Write the launch's config and preferences, then open the copy in its first pane's folder and record its pid. */
export function launchScript(n: number, control: boolean): string {
	const lines = configLines(n, control);
	for (const l of lines)
		need(/^[a-z-]+ = (?:[A-Z_]+=)?[A-Za-z0-9:/._-]+$/.test(l), "config line");
	const first = LAUNCHES[n - 1]?.panes[0] ?? "";
	return `set -e
if pgrep -x yenverify > /dev/null; then echo "app_before=yes"; exit 1; fi
C="$HOME/Library/Application Support/${PC_DOMAIN}"
mkdir -p "$C"
printf '%s\\n' ${lines.map((l) => `'${l}'`).join(" ")} > "$C/config.yen"
defaults write ${PC_DOMAIN} SUEnableAutomaticChecks -bool false
defaults write ${PC_DOMAIN} ${SESSIONS_KEY} -bool false
echo "sessions_${n}=$(defaults read ${PC_DOMAIN} ${SESSIONS_KEY})"
defaults write ${PC_DOMAIN} ${TOKEN_KEY} -bool ${LAUNCHES[n - 1]?.privacy ? "true" : "false"}
${LAUNCHES[n - 1]?.privacy ? tokenRecord(control) : ""}
open -a "${PC_APP}" "${P}/work/${first}"
pid=""
i=0
while [ -z "$pid" ] && [ $i -lt 600 ]; do pid=$(pgrep -x yenverify | head -1 || true); [ -n "$pid" ] || sleep 0.05; i=$((i+1)); done
test -n "$pid"
echo "$pid" > "${P}/out/app-pid-${n}"
echo "app_pid_${n}=$pid"
echo "marker=pc-launch-${n}"
`;
}

/** Open the launch's other panes one at a time and wait for each pane's last line, up to 180 s each. */
export function panesScript(n: number): string {
	const panes = LAUNCHES[n - 1]?.panes ?? [];
	return `for l in ${panes.join(" ")}; do
  [ "$l" = "${panes[0]}" ] || open -a "${PC_APP}" "${P}/work/$l"
  i=0
  while [ ! -e "${P}/out/$l.done" ] && [ $i -lt 720 ]; do sleep 0.25; i=$((i+1)); done
  if [ -e "${P}/out/$l.done" ]; then echo "pane_$l=done"; else echo "pane_$l=timeout"; fi
done
echo "marker=pc-panes-${n}"
`;
}

/**
 * Count the stand-in's \`ide detect\` processes left after the exit pane's
 * shell has ended, from one ps snapshot; then end each one by the pid found
 * for that exact stub path, count again, and lift the mark. Every pattern keeps a bracket in
 * \`[y]en\`, so no shell or grep that carries the pattern matches itself.
 */
export function exitLeftScript(p: string): string {
	const re = `${p}/stub/[y]en ide detect`;
	return `ps -A -o pid=,command= > "${p}/out/exit-ps.txt"
grep -- "${re}" "${p}/out/exit-ps.txt" | awk '{print $1}' > "${p}/out/exit-left.pids" || true
echo "p_exit.left=$(grep -c . "${p}/out/exit-left.pids" || true)"
for q in $(cat "${p}/out/exit-left.pids"); do
  if ps -o command= -p "$q" 2> /dev/null | grep -q -- "${re}"; then kill -TERM "$q" 2> /dev/null || true; fi
done
i=0
while [ $i -lt 20 ] && ps -A -o command= | grep -q -- "${re}"; do sleep 0.25; i=$((i+1)); done
echo "exit_left_after=$(ps -A -o command= | grep -c -- "${re}" || true)"
rm -f "${p}/out/exit-stub.log.block"
`;
}

/**
 * End the launch: for the first launch, wait for the exit pane's shell to end
 * and count the stand-in's detects left (\`exitLeftScript\`); then SIGTERM the
 * recorded pid and wait up to 30 s for it to end.
 */
export function endScript(n: number): string {
	const exitPane =
		n === 1
			? `s=$(cat "${P}/out/exit.shell" 2> /dev/null || echo 0)
i=0
while [ "$s" != 0 ] && kill -0 "$s" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if [ "$s" != 0 ] && ! kill -0 "$s" 2> /dev/null; then echo "p_exit.ended=yes"; else echo "p_exit.ended=no"; fi
sleep 2
${exitLeftScript(P)}`
			: "";
	return `${exitPane}pid=$(cat "${P}/out/app-pid-${n}")
test "$(ps -o comm= -p "$pid")" = "${PC_APP}/Contents/MacOS/yenverify"
kill -TERM "$pid"
i=0
while kill -0 "$pid" 2> /dev/null && [ $i -lt 120 ]; do sleep 0.25; i=$((i+1)); done
if kill -0 "$pid" 2> /dev/null; then echo "ended_${n}=no"; else echo "ended_${n}=yes"; fi
echo "marker=pc-end-${n}"
`;
}

/** Print every pane marker, and judge the hook's reports, texts and quiet exit from the files. */
export function collectScript(): string {
	return `cd "${P}/out"
cat ./*.txt 2> /dev/null | grep '^p_' || true
s=$(cat main.surface 2> /dev/null || echo none)
echo "p_hook.reports=$(grep -c . reports.txt 2> /dev/null || true)"
first=$(head -1 reports.txt 2> /dev/null || true)
if [ -n "$first" ] && [ "\${first%% *}" = "$s" ]; then echo "p_hook.surface=same"; else echo "p_hook.surface=other"; fi
echo "p_hook.directory=\${first#* }"
if grep -qxF "yen pane: hook payload has no absolute new_cwd" hook-rel.out 2> /dev/null; then echo "p_hook-rel.text=yes"; else echo "p_hook-rel.text=no"; fi
if grep -qxF "yen pane: hook payload on stdin is not JSON" hook-json.out 2> /dev/null; then echo "p_hook-json.text=yes"; else echo "p_hook-json.text=no"; fi
if [ -e hook-outside.out ] && [ ! -s hook-outside.out ]; then echo "p_hook-outside.quiet=yes"; else echo "p_hook-outside.quiet=no"; fi
echo "clt_installer_processes=$(ps -A -o comm= | grep -c 'Install Command Line Developer Tools' || true)"
echo "yenverify_left=$(pgrep -x yenverify | wc -l | tr -d ' ')"
echo "marker=pc-collect"
`;
}

/** The CLI entry script copied alone to a new folder, run with no YEN_LIB and a home with no Applications folder; this clone never installs a YEN.app, which the step checks. The control copies the bundle's lib beside it. */
export function resourcesScript(control: boolean): string {
	return `set -e
A="${PC_APP}/Contents/Resources"
T="${P}/res-alone"
mkdir -p "$T/bin" "$T/home"
cp "$A/bin/yen" "$T/bin/yen"
${control ? 'cp -R "$A/lib" "$T/lib"\n' : ""}if test ! -e /Applications/YEN.app && test ! -e "$T/home/Applications/YEN.app"; then echo "p_res-missing.no-app=yes"; else echo "p_res-missing.no-app=no"; fi
rc=0
env -i HOME="$T/home" PATH=/usr/bin:/bin:/usr/sbin:/sbin perl -e 'alarm 30; exec @ARGV or exit 127' "$T/bin/yen" version > "$T/out" 2>&1 || rc=$?
echo "p_res-missing.exit=$rc"
if grep -qxF "Error: Cannot locate YEN resources" "$T/out"; then echo "p_res-missing.text=yes"; else echo "p_res-missing.text=no"; fi
echo "p_res-missing.solutions=$(grep -cE '^  [123]\\. ' "$T/out" || true)"
echo "marker=pc-resources"
`;
}

export interface PaneStep {
	name: string;
	script: string;
	seconds: number;
}

/** The run's steps after identify and the push of the copy. */
export function paneSteps(appSha: string, control: boolean): PaneStep[] {
	return [
		{ name: "pc-tools", script: toolsScript(control), seconds: 120 },
		{ name: "pc-app", script: appScript(appSha), seconds: 300 },
		{ name: "pc-resources", script: resourcesScript(control), seconds: 60 },
		...LAUNCHES.flatMap((l, i) => [
			{
				name: `pc-launch-${i + 1}`,
				script: launchScript(i + 1, control),
				seconds: 120,
			},
			{
				name: `pc-panes-${i + 1}`,
				script: panesScript(i + 1),
				seconds: 180 * l.panes.length + 60,
			},
			...(l.privacy
				? [{ name: "pc-token", script: tokenScript(i + 1), seconds: 120 }]
				: []),
			{ name: `pc-end-${i + 1}`, script: endScript(i + 1), seconds: 120 },
		]),
		{ name: "pc-collect", script: collectScript(), seconds: 60 },
	];
}

// ---- the record and its judgment ----

export interface PaneRecord {
	id: string;
	control: boolean;
	copy: { commit: string; version: string; exe_sha256: string };
	checks: Record<string, string>;
	steps: Record<string, Record<string, string>>;
}

const VALUE = /^[A-Za-z0-9._/@-]{0,64}$/;

/** The pane markers of the collect step, keyed by label; a value outside the plain set reads as `other`. */
export function checksOf(kv: Record<string, string>): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [k, v] of Object.entries(kv)) {
		if (!k.startsWith("p_")) continue;
		const label = k.slice(2);
		if (PANE_LABELS.has(label)) out[label] = VALUE.test(v) ? v : "other";
	}
	return out;
}

export interface PaneFact {
	fact: string;
	holds: boolean;
	observed: string;
}

const matches = (e: Expect, v: string | undefined) =>
	v !== undefined &&
	(typeof e.expect === "string" ? v === e.expect : e.expect.includes(v));

/** Each fact of a record: it holds when every check gives its value. */
export function judgePane(r: PaneRecord): PaneFact[] {
	return Object.entries(PANE_FACTS).map(([fact, checks]) => ({
		fact,
		holds: checks.every((c) => matches(c, r.checks[c.label])),
		observed: checks
			.map((c) => `${c.label} ${r.checks[c.label] ?? "missing"}`)
			.join(", "),
	}));
}

/** Why a record does not stand: a wrong run, a candidate whose copy is not the signed one, or a control fact that holds. */
export function paneFindings(r: PaneRecord, commit: string): string[] {
	const out: string[] = [];
	const plan = PC_RUNS[r.id];
	if (!plan) return [`${r.id}: no such run`];
	if (r.control !== plan.control)
		out.push(`${r.id}: the control mark is wrong`);
	if (r.copy.commit !== commit)
		out.push(
			`${r.id}: the copy carries commit ${r.copy.commit}, not ${commit}`,
		);
	for (const n of LAUNCHES.map((_, i) => i + 1))
		if (r.steps[`pc-end-${n}`]?.[`ended_${n}`] !== "yes")
			out.push(`${r.id}: launch ${n} did not end by SIGTERM`);
	if (plan.control)
		for (const f of judgePane(r).filter((x) => x.holds))
			out.push(`${r.id}: the control does not fail ${f.fact}`);
	return out;
}
