// The sudo stub of the runtime capture fixture and the reader of its log.
//
// The stub logs one line per invocation. Each argument is written as `x`
// followed by the hex of its bytes, and arguments are separated by a space,
// so an argument holding a space, a newline or nothing reads back unchanged
// and the number of lines is the number of calls.

/** A POSIX sh script that appends one line per call to `logPath`. */
export function sudoStubScript(logPath: string): string {
	if (logPath.includes("'"))
		throw new Error("the sudo stub log path holds a quote");
	return `#!/bin/sh
{
  for a in "$@"; do
    printf 'x%s ' "$(printf '%s' "$a" | /usr/bin/od -An -tx1 | /usr/bin/tr -d ' \\n')"
  done
  printf '\\n'
} >> '${logPath}'
exit 0
`;
}

const TOKEN = /^x((?:[0-9a-f]{2})*)$/;

/** The argument arrays of each logged call, in order. */
export function sudoCalls(text: string): string[][] {
	if (text.length === 0) return [];
	const lines = text.split("\n");
	// The text after the last newline is an unfinished line, never a call.
	lines.pop();
	return lines.map((line) =>
		line
			.split(" ")
			.filter((token) => token.length > 0)
			.map((token) => {
				const m = TOKEN.exec(token);
				return m
					? Buffer.from(m[1] ?? "", "hex").toString("utf8")
					: `<unreadable ${token}>`;
			}),
	);
}
