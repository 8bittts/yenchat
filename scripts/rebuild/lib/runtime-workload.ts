// The work each launch of the runtime runner (`83-app-runtime.ts`) does: which
// launches one app gets, the config and shell startup files of its fixture
// home, and the parsers that turn the shells' files into numbers. A parser
// throws on a missing, partial or out-of-order value; it never returns a
// number for one.

import { statSync } from "node:fs";

/** One launch of a run. */
export interface Variant {
	key: string;
	/** Added to a metric's name; empty for the shipped settings. */
	suffix: string;
	sessions: boolean;
	pane: "comfortable" | "compact";
	shell: "zsh" | "bash";
	/** The whole workload, or only its first step. */
	full: boolean;
}

const SHIPPED: Variant = {
	key: "shipped",
	suffix: "",
	sessions: true,
	pane: "comfortable",
	shell: "zsh",
	full: true,
};
const part = (key: string, change: Partial<Variant>): Variant => ({
	...SHIPPED,
	full: false,
	key,
	suffix: `-${key}`,
	...change,
});

/**
 * The launches of one app. The first has the release's defaults and does the
 * whole workload; the others print, or start bash panes. A stock Ghostty has
 * neither sessions nor pane styles.
 */
export function variantsFor(copy: "verify" | "as-is"): Variant[] {
	if (copy === "as-is")
		return [
			{ ...SHIPPED, sessions: false },
			part("bash", { sessions: false, shell: "bash" }),
		];
	return [
		SHIPPED,
		part("sessions-off", { sessions: false }),
		part("compact", { pane: "compact" }),
		part("compact-sessions-off", { pane: "compact", sessions: false }),
		part("bash", { shell: "bash" }),
	];
}

/** Metrics where a larger value is better; for every other one a smaller value is. */
export const higherIsBetter = (metric: string): boolean =>
	metric.startsWith("scroll-throughput");

/**
 * The config lines a launch adds to `RUNTIME_CONFIG`. login(1) sets HOME from
 * the account, so a plain bash would read the operator's own startup files;
 * `--rcfile` names the fixture's instead.
 */
export function paneConfig(variant: Variant, home: string): string {
	return variant.shell === "bash"
		? `command = direct:/bin/bash --rcfile ${home}/bashrc\n`
		: "";
}

// The prompt is on screen when zle starts to read a line, after every precmd
// hook of the app's integration. The stamp is a new file: its birth time needs
// no clock in the shell, so zsh and bash are timed alike. The first shell then
// runs the workload; a later one sleeps, so a stray key runs nothing.
export const ZSHRC = `zmodload zsh/datetime
HISTFILE="$ZDOTDIR/.zsh_history"
_bud_prompt() {
  if [[ -e "$BUD_OUT/prompt" ]]; then
    : > "$BUD_OUT/pane-$$"
    BUFFER=' exec /bin/sleep 3600'
  else
    : > "$BUD_OUT/prompt"
    BUFFER=' _bud_run'
  fi
  zle accept-line
}
zle -N zle-line-init _bud_prompt
_bud_print() {
  local -i i=0
  local c reply=
  while (( i < BUD_SCROLL_REPEAT )); do
    /bin/cat -- "$BUD_SCROLL_FILE" || return 1
    (( i += 1 ))
  done
  # The terminal answers only after it has read all that came before.
  print -rn -- $'\\e[6n'
  while read -s -t "\${BUD_WAIT_S:-60}" -k 1 c; do
    reply+=$c
    [[ $c == R ]] && break
  done
  [[ $reply == $'\\e['<->';'<->R ]]
}
_bud_run() {
  local t0 t1 bud_state=ok c
  local -i n=0
  local -a size
  while [[ ! -e "$BUD_OUT/go-scroll" ]]; do /bin/sleep 0.05; done
  # The app may start the shell before the window has its configured size.
  size=($(/bin/stty size))
  print -r -- "columns=$size[2]" > "$BUD_OUT/shell.part"
  print -r -- "lines=$size[1]" >> "$BUD_OUT/shell.part"
  /bin/mv "$BUD_OUT/shell.part" "$BUD_OUT/shell.txt"
  /bin/stty -echo -icanon min 1 time 0
  t0=$EPOCHREALTIME
  _bud_print || bud_state=failed
  t1=$EPOCHREALTIME
  {
    print -r -- "start=$t0"
    print -r -- "end=$t1"
    print -r -- "repeat=$BUD_SCROLL_REPEAT"
    print -r -- "status=$bud_state"
  } > "$BUD_OUT/scroll.part"
  /bin/mv "$BUD_OUT/scroll.part" "$BUD_OUT/scroll.txt"
  print -n -- $'\\e[H\\e[2J'
  while (( n < BUD_KEYS )); do
    if read -s -t 20 -k 1 c; then
      print -r -- "$EPOCHREALTIME \${(q)c}" >> "$BUD_OUT/keys.txt"
      (( n += 1 ))
    else
      print -r -- "timeout" >> "$BUD_OUT/keys.txt"
      break
    fi
  done
  : > "$BUD_OUT/done"
  exec /bin/sleep 3600
}
`;

/** bash 3.2 has no line-editor hook, so its stamp is the prompt command's. */
export const BASHRC = `unset HISTFILE
_bud_prompt() {
  if [ -e "$BUD_OUT/prompt" ]; then
    : > "$BUD_OUT/pane-$$"
  else
    : > "$BUD_OUT/prompt"
  fi
  exec /bin/sleep 3600
}
PROMPT_COMMAND=_bud_prompt
`;

/** A fixed print: 80-byte numbered lines, every eighth one colored. */
export function scrollText(mib: number): string {
	const lines: string[] = [];
	const body =
		"abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-+=";
	const count = Math.floor((mib * 1048576) / 80);
	for (let i = 0; i < count; i++) {
		const text = `${String(i).padStart(8, "0")} ${body}`.slice(0, 79);
		lines.push(
			i % 8 === 0 ? `\u001b[3${i % 7}m${text.slice(0, 70)}\u001b[0m` : text,
		);
	}
	return `${lines.join("\n")}\n`;
}

export function keyValues(text: string): Record<string, string> {
	const out: Record<string, string> = {};
	for (const line of text.split("\n")) {
		const at = line.indexOf("=");
		if (at > 0) out[line.slice(0, at)] = line.slice(at + 1);
	}
	return out;
}

/** The milliseconds since the epoch at which a stamp file was made. */
export function stampMs(path: string): number {
	return Number(statSync(path, { bigint: true }).birthtimeNs) / 1e6;
}

/** Seconds the print took; throws unless it ran whole and the terminal confirmed it. */
export function scrollSeconds(text: string, repeat: number): number {
	const v = keyValues(text);
	const seconds = Number(v.end ?? Number.NaN) - Number(v.start ?? Number.NaN);
	if (v.status !== "ok" || Number(v.repeat) !== repeat || !(seconds > 0))
		throw new Error(
			`the print is no measurement: status ${v.status ?? "none"}, ${v.repeat ?? 0} of ${repeat} prints, ${seconds} s`,
		);
	return seconds;
}

/** MiB per second of `repeat` prints of a file of `bytes`. */
export function scrollRate(
	text: string,
	bytes: number,
	repeat: number,
): number {
	if (!(bytes > 0)) throw new Error("the print has no file");
	return (bytes * repeat) / 1048576 / scrollSeconds(text, repeat);
}

/**
 * Milliseconds from each send to the shell's read of that key. `read` has one
 * `<epoch s> <key>` line a key, `sent` one `<n> <send us> <reply us> <ok>`.
 */
export function keyLatencies(
	read: string,
	sent: string,
	keys: number,
): number[] {
	const arrivals = read
		.trim()
		.split("\n")
		.map((l) => l.split(" "));
	const sends = sent
		.trim()
		.split("\n")
		.map((l) => l.split(" "));
	const foreign = arrivals.filter((a) => a[1] !== "a").length;
	const refused = sends.filter((s) => s[3] !== "ok").length;
	if (
		arrivals.length !== keys ||
		sends.length !== keys ||
		foreign + refused > 0
	)
		throw new Error(
			`every key must arrive, and no other: sent ${sends.length} of ${keys}, refused ${refused}, read ${arrivals.length}, other ${foreign}`,
		);
	const out = arrivals.map(
		(a, i) => Number(a[0]) * 1000 - Number(sends[i]?.[1]) / 1000,
	);
	if (out.some((ms) => !(ms > 0 && ms < 5000)))
		throw new Error("a key latency is outside 0 to 5000 ms");
	return out;
}

/** Why the watch does not prove that the window stayed in front; empty when it does. */
export function focusProblem(watch: string, seconds: number): string {
	const samples = watch.split("\n").filter((l) => l.startsWith("front="));
	const away = samples.filter((l) => l !== "front=1");
	const others = new Set(away.map((l) => l.replace(/^front=0 ?/, "")));
	if (away.length > 0)
		return `the window was not in front in ${away.length} of ${samples.length} samples (${[...others].join(", ")}); leave the Mac alone during a run`;
	// The watch samples twice a second.
	if (samples.length < seconds)
		return `the focus watch gave ${samples.length} samples in ${Math.round(seconds)} s`;
	return "";
}

/** PersistentSessionReaper asks each session once in this many seconds. */
const SWEEP_S = 600;

/**
 * Seconds a launch of `launchS` must wait so that the operator's own YEN does
 * not check its sessions meanwhile: each check writes the logs and preferences
 * that the launch must leave unchanged. A wrong guess fails the launch.
 */
export function sweepWait(
	logs: string[],
	nowS: number,
	launchS: number,
): number {
	const checks = logs.flatMap((log) =>
		[
			...log.matchAll(/^\[(\d+)\] \[info\] \(default\): client connected/gm),
		].map((m) => Number(m[1])),
	);
	if (checks.length === 0) return 0;
	const next = Math.max(...checks) + SWEEP_S;
	// The system may bring the check forward, and saves the preferences later.
	const over = next + 20;
	return nowS + launchS > next - 2 && nowS < over ? over - nowS : 0;
}
