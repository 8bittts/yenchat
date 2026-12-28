import assert from "node:assert/strict";
import type { CliCase } from "./vt-cli-cases";
import type { CliAnswer } from "./vt-cli-oracle";

const CACHE = ".local/state/yen/ssh_cache";

/** Stands in for `ssh`: it records its calls and connects to nothing. */
const SSH = `#!/bin/sh
{ printf '%s' "$TERM"; printf '|%s' "$@"; echo; } | sed 's/yen-ssh-[A-Za-z0-9_-]*/yen-ssh-ID/' >> "$HOME/calls"
case "$1" in -G) cat "$HOME/answer"; echo quiet >&2; exit "\${RESOLVED:-0}";; esac
case "$*" in *infocmp*) cat > "$HOME/entry"; echo note >&2; echo hidden; exit "\${INSTALLED:-0}";; esac
echo remote
[ "$STATUS" = signal ] && kill -KILL $$
exit "\${STATUS:-0}"
`;

const answer = (...lines: string[]) =>
	["host x", "user ann", "hostname example.com", ...lines, ""].join("\n");
const TERMINAL = answer("port 22", "requesttty force");

const connect = (
	line: string,
	config = TERMINAL,
	env: Record<string, string> = {},
	files: Record<string, string> = {},
): CliCase => ({
	args: ["+ssh", ...line.split(" ").filter(Boolean)],
	env: { PATH: "$HOME/bin:/usr/bin:/bin", TERM: "xterm-yen", ...env },
	files: { "bin/ssh": SSH, answer: config, ...files },
	read: ["calls", CACHE],
});

const usage = ["", "--", "--nope host", "--nope --verbose=x word"]
	.concat("--terminfo", "--ssh", "--nope", "--cache=maybe -- host", "host -h")
	.map((line) => connect(line));

const connections = [
	{ ...connect("host"), read: ["calls", CACHE, "entry"] },
	...["--verbose host ls -l", "--terminfo=false host ls", "--ssh= host"],
	...["--terminfo=false --forward-env=false host", "--forward-env=false host"],
	...["--cache=false --verbose host", "--verbose -- -p 22 host -v ls"],
	...["--verbose -vp22 host -t", "--verbose -tt -vp 22 host -- ls"],
	...["--verbose -O check host", "--verbose -V", "--verbose -NG host"],
	...["--verbose -t -- host ls", "-- host", "host -- -l", "-lann -t host"],
	...["--ssh=$HOME/none --terminfo=false host", "--ssh=none host"],
	...["--ssh=$HOME/answer --terminfo=false host", "--ssh=$HOME/bin host"],
].map((line) => (typeof line === "string" ? connect(line) : line));

const resolved = [
	answer("port 2222", "requesttty force"),
	"user ann\nhostname ::1\nport 2222\nrequesttty force\n",
	"user ann\nhostname ::1\nrequesttty force\n",
	"user a+b\nhostname example.com\nrequesttty force\n",
	"hostname example.com\n",
	"user ann\nport 22\n",
	"",
	answer("requesttty true"),
	answer("requesttty auto"),
	answer("requesttty false"),
	answer("requesttty force", "sessiontype none"),
	answer("requesttty force", "forkafterauthentication yes"),
	answer("requesttty force", "stdinnull yes"),
	answer("requesttty force", "stdinnull no", "remotecommand tmux"),
].map((config) => connect("--verbose host", config));

const outcomes = [
	connect("--verbose host", TERMINAL, { RESOLVED: "1" }),
	connect("--verbose host", TERMINAL, { INSTALLED: "1" }),
	connect("--forward-env=false host", TERMINAL, { INSTALLED: "2" }),
	connect("--verbose host", TERMINAL, { STATUS: "3" }),
	connect("--verbose host", TERMINAL, { STATUS: "signal" }),
	connect("--verbose host", TERMINAL, { TMPDIR: "$HOME/tmp//" }),
	connect("--verbose host", TERMINAL, {}, { [CACHE]: "ann@example.com|5|old" }),
	connect("--verbose host", TERMINAL, {}, { ".local/state/yen": "a file" }),
];

const HOSTS = [
	"example.com|4102444800|a",
	"ann@example.com|0|a",
	" ann@example.com|$NOW-810000000|b ",
	"ann@example.com|5|c",
	"bob@example.com:2222|-9223372036854775808|a",
	"ann@[::1]:22|253402300800",
	"||x@y|9223372036854775807|a|b",
	"broken|soon|a",
	"alone",
	"leap|4107542399|a",
	"later|$NOW-90|a",
	"hour|$NOW-5400|a",
	"weeks|$NOW-1641600|a",
	"",
].join("\n");

const cached = (
	args: string[],
	files: Record<string, string> = { [CACHE]: HOSTS },
): CliCase => ({ args: ["+ssh-cache", ...args], files, read: [CACHE] });

const cache = [
	...["", "example.com", "ann@example.com", "example.com:2222", "none.com"],
	...["example.com:22", "ann@::1", "ann@[::1]:22", "::1", "carl@example.com"],
	...["--host=example.com", "--host=example.com again", "a b", "x@y", "a_b"],
	...["--clear", "--clear example.com", "--add=a --remove=b", "--nope", "-x"],
	...["--remove=ann@example.com", "--remove=none", "--remove=a:0", "--remove"],
	...["--add=new.com", "--add=ann@example.com", "--add=a@b:22", "--add="],
	...["--add=a@b:022", "--add=a@b:65536", "--add=a@b:", "--add=@b", "--add=a@"],
	...["--add=-a", "--add=a-.b", "--add=a.", "--add=a..b", "--add=a!@b"],
	...["--add=[a]:22", "--add=[::1]", "--add=fe80::1%en0", "--add=1.2.3.4"],
	...["--add=::ffff:1.2.3.4", "--add=:::", "--add=a@b@c", "--add=1::2::3"],
	...["--prune=1h", "--prune=2w", "--prune=999ms", "--prune=5", "--prune"],
	...["--prune=1s", "--clear=false", "--clear=no", "--clear=x"],
].map((line) => cached(line.split(" ").filter(Boolean)));

const absent = ["", "example.com", "--clear", "--remove=a", "--prune=1h"]
	.concat("--add=a.com")
	.flatMap((line) =>
		[{}, { ".local/state/yen": "a file" }, { [`${CACHE}/x`]: "a folder" }].map(
			(files) => ({ ...cached([line].filter(Boolean), files), read: [] }),
		),
	);

export const SSH_CASES: CliCase[] = [
	...[...usage, ...connections, ...resolved, ...outcomes],
	...[...cache, ...absent, cached([], { [CACHE]: "x".repeat(530_000) })],
	cached([`--add=${"a".repeat(64)}.com`]),
	cached([`--add=${"a".repeat(65)}@b`]),
];

export const TERMINFO_FILE = "yen-vt/Sources/YenVT/CLITerminfo.swift";

/** The entry that the engine sends to a new host, and the version that its cache keeps for it. */
export function terminfoText(answers: CliAnswer[]) {
	const { after } = answers.find(({ after }) => after?.entry) ?? {};
	const version = after?.[CACHE]?.match(/\|([0-9a-f]+)$/)?.[1];
	assert(after?.entry?.endsWith("\n") && version, "ssh got no terminfo entry");
	return [
		"// Written by scripts/rebuild/138-vt-cli-answers.ts from the engine's own output. Do not edit.",
		"enum CLITerminfo {",
		`    static let version = "${version}"`,
		`    static let source = ##"""\n${after.entry}\n"""##`,
		"}\n",
	].join("\n");
}
