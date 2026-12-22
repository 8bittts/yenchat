// The terminal queries the capture shell sends (`lib/fixture-shell.ts`) and the
// rules for their replies. With persistent sessions on, zmx stands between the
// program and the app, so a program must get each reply exactly once, and the
// same reply as with sessions off.

const ESC = "\x1b";
const ST = `${ESC}\\`;
/** A record holds ESC and BEL as the text `\x1b` and `\x07`. */
const E = String.raw`\\x1b`;
const END = String.raw`(?:\\x07|\\x1b\\)`;
const RGB = "rgb:[0-9a-f]{4}/[0-9a-f]{4}/[0-9a-f]{4}";

export interface Query {
	/** The key of the reply in a capture's `shell.replies`. */
	name: string;
	bytes: string;
	/** One reply, as a pattern over the record's text. */
	reply: string;
}

const color = (name: string, ps: string): Query => ({
	name,
	bytes: `${ESC}]${ps};?${ST}`,
	reply: `${E}\\]${ps};${RGB}${END}`,
});
/** 0 says that the terminal does not know the mode, so it is no answer here. */
const mode = (number: number): Query => ({
	name: `mode-${number}`,
	bytes: `${ESC}[?${number}$p`,
	reply: `${E}\\[\\?${number};[1-4]\\$y`,
});

export const QUERIES: Query[] = [
	{
		name: "xtversion",
		bytes: `${ESC}[>q`,
		reply: `${E}P>\\|yen [0-9.]{1,20}${E}\\\\`,
	},
	{ name: "da1", bytes: `${ESC}[c`, reply: `${E}\\[\\?[0-9;]{1,64}c` },
	{ name: "da2", bytes: `${ESC}[>c`, reply: `${E}\\[>[0-9;]{1,64}c` },
	color("color-foreground", "10"),
	color("color-background", "11"),
	color("palette-1", "4;1"),
	mode(1004),
	mode(2004),
	mode(2026),
	mode(2027),
	{
		// XTGETTCAP for TN, whose value is `xterm-yen`.
		name: "xtgettcap-tn",
		bytes: `${ESC}P+q544e${ST}`,
		reply: `${E}P1\\+r544[Ee]=787465726[Dd]2[Dd]79656[Ee]${E}\\\\`,
	},
];
/** What arrived after the last reply had ended. */
export const TRAILING = "trailing";

type Replies = Record<string, string> | undefined;

/** Why a capture's replies are not one reply to each query and nothing else. */
export function replyFindings(replies: Replies): string[] {
	const out = QUERIES.flatMap(({ name, reply }) => {
		const text = replies?.[name];
		if (text === undefined) return [`${name} was not asked`];
		if (text === "") return [`${name} has no reply`];
		if (new RegExp(`^${reply}$`).test(text)) return [];
		return new RegExp(`^(?:${reply}){2,}$`).test(text)
			? [`${name} has more than 1 reply: ${text}`]
			: [`${name} has another reply: ${text}`];
	});
	const late = replies?.[TRAILING];
	if (late !== "")
		out.push(
			late === undefined
				? "the end of the replies was not read"
				: `bytes arrived after the last reply: ${late}`,
		);
	return out;
}

interface Capture {
	guest?: { copy?: { exe_sha256?: string } };
	shell?: { replies?: Record<string, string> };
}

/** Both captures' own findings, then each reply that sessions change. */
export function replyPairFindings(off: Capture, on: Capture): string[] {
	const copy = (c: Capture) => c.guest?.copy?.exe_sha256;
	const at = (c: Capture, name: string) => c.shell?.replies?.[name];
	return [
		...(copy(off) !== undefined && copy(off) === copy(on)
			? []
			: ["the 2 captures are not of one app"]),
		...replyFindings(off.shell?.replies).map((f) => `sessions off: ${f}`),
		...replyFindings(on.shell?.replies).map((f) => `sessions on: ${f}`),
		...QUERIES.filter(({ name }) => at(off, name) !== at(on, name)).map(
			({ name }) =>
				`${name} differs: ${at(off, name)} with sessions off, ${at(on, name)} with sessions on`,
		),
	];
}
