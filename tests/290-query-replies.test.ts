import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidateReplyFindings } from "../scripts/rebuild/102-guest-runtime-capture";
import { makeFixture } from "../scripts/rebuild/lib/fixture-shell";
import {
	QUERIES,
	replyFindings,
	replyPairFindings,
} from "../scripts/rebuild/lib/query-replies";

const ESC = "\x1b";
const ST = `${ESC}\\`;

/** Each query a program sends, and the answer a terminal gives once. */
const TERMINAL: Record<string, [query: string, reply: string]> = {
	xtversion: [`${ESC}[>q`, `${ESC}P>|yen 2.0.0${ST}`],
	da1: [`${ESC}[c`, `${ESC}[?62;22;52c`],
	da2: [`${ESC}[>c`, `${ESC}[>1;10;0c`],
	"color-foreground": [`${ESC}]10;?${ST}`, `${ESC}]10;rgb:ffff/ffff/ffff${ST}`],
	"color-background": [`${ESC}]11;?${ST}`, `${ESC}]11;rgb:2626/2b2b/3636${ST}`],
	"palette-1": [`${ESC}]4;1;?${ST}`, `${ESC}]4;1;rgb:e0e0/6c6c/7575${ST}`],
	"mode-1004": [`${ESC}[?1004$p`, `${ESC}[?1004;2$y`],
	"mode-2004": [`${ESC}[?2004$p`, `${ESC}[?2004;2$y`],
	"mode-2026": [`${ESC}[?2026$p`, `${ESC}[?2026;2$y`],
	"mode-2027": [`${ESC}[?2027$p`, `${ESC}[?2027;1$y`],
	"xtgettcap-tn": [
		`${ESC}P+q544e${ST}`,
		`${ESC}P1+r544E=787465726D2D79656E${ST}`,
	],
};
type Answers = [wait: number, reply: string][];
const hex = (text: string) => Buffer.from(text, "latin1").toString("hex");
const shown = (text: string) => text.replaceAll(ESC, "\\x1b");

/** What the fixture shell wrote for a terminal whose answers are changed by name. */
function ask(changed: Record<string, Answers> = {}): Record<string, string> {
	const fixture = makeFixture();
	const dir = mkdtempSync(join(tmpdir(), "t290-"));
	try {
		const zshrc = readFileSync(join(fixture.zdotdir, ".zshrc"), "utf8");
		const script = join(dir, "ask.zsh");
		writeFileSync(
			script,
			`P1_OUT=${dir}\nZDOTDIR=${dir}\n${zshrc}\n_p1_ask_terminal\n`,
		);
		const plan = Object.entries(TERMINAL).map(([name, [query, reply]]) => [
			hex(query),
			(changed[name] ?? [[0, reply] as [number, string]]).map(([wait, r]) => [
				wait,
				hex(r),
			]),
		]);
		const r = spawnSync(
			"python3",
			[
				join(import.meta.dir, "fixtures/query-terminal.py"),
				script,
				JSON.stringify(Object.fromEntries(plan)),
			],
			{ encoding: "utf8", timeout: 60_000 },
		);
		expect([r.status, r.stderr]).toEqual([0, ""]);
		const path = join(dir, "replies.txt");
		expect(existsSync(path)).toBe(true);
		return Object.fromEntries(
			readFileSync(path, "utf8")
				.trim()
				.split("\n")
				.map((line) => {
					const at = line.indexOf("=");
					return [
						line.slice(0, at),
						shown(Buffer.from(line.slice(at + 1), "hex").toString("latin1")),
					];
				}),
		);
	} finally {
		rmSync(fixture.home, { recursive: true, force: true });
		rmSync(dir, { recursive: true, force: true });
	}
}

const reply = (name: string) => (TERMINAL[name] as [string, string])[1];
const once = Object.fromEntries(
	Object.keys(TERMINAL).map((name) => [name, shown(reply(name))]),
);

describe("the fixture shell keeps every byte the terminal answers", () => {
	test("a terminal that answers each query once", () => {
		expect(ask()).toEqual({ ...once, trailing: "" });
	}, 60_000);

	test("a doubled, a missing and a late reply", () => {
		const da1 = reply("da1");
		const last = reply("xtgettcap-tn");
		expect(
			ask({
				da1: [
					[0, da1],
					[0.05, da1],
				],
				"mode-2026": [],
				"xtgettcap-tn": [
					[0, last],
					[0.6, last],
				],
			}),
		).toEqual({
			...once,
			da1: shown(da1 + da1),
			"mode-2026": "",
			trailing: shown(last),
		});
	}, 60_000);
});

describe("the replies of a capture", () => {
	const good = { ...once, trailing: "" };

	test("one reply to each query stands", () => {
		expect(QUERIES.map((q) => q.name)).toEqual(Object.keys(TERMINAL));
		expect(replyFindings(good)).toEqual([]);
	});

	test("each query fails alone when its reply is doubled, missing, foreign or not asked", () => {
		for (const { name } of QUERIES) {
			const text = good[name as keyof typeof good];
			const of = (value: string | undefined) => {
				const replies: Record<string, string> = { ...good };
				if (value === undefined) delete replies[name];
				else replies[name] = value;
				return replyFindings(replies).map((f) => f.split(":")[0]);
			};
			expect(of(text + text)).toEqual([`${name} has more than 1 reply`]);
			expect(of("")).toEqual([`${name} has no reply`]);
			expect(of(`${text}x`)).toEqual([`${name} has another reply`]);
			expect(of(undefined)).toEqual([`${name} was not asked`]);
		}
	});

	test("an unknown mode, another terminal name and a late reply fail", () => {
		expect(
			replyFindings({ ...good, "mode-2026": "\\x1b[?2026;0$y" }),
		).toHaveLength(1);
		expect(
			replyFindings({
				...good,
				"xtgettcap-tn": "\\x1bP1+r544E=787465726D\\x1b\\",
			}),
		).toHaveLength(1);
		expect(replyFindings({ ...good, trailing: once.da1 ?? "" })).toHaveLength(
			1,
		);
	});

	test("sessions change no reply, and both captures are of one app", () => {
		const capture = (replies: Record<string, string>, exe = "a") => ({
			guest: { copy: { exe_sha256: exe } },
			shell: { replies },
		});
		expect(replyPairFindings(capture(good), capture(good))).toEqual([]);
		expect(
			replyPairFindings(
				capture(good),
				capture({ ...good, "mode-1004": "\\x1b[?1004;1$y" }),
			),
		).toEqual([expect.stringMatching(/^mode-1004 differs: /)]);
		expect(replyPairFindings(capture(good), capture(good, "b"))).toEqual([
			"the 2 captures are not of one app",
		]);
		expect(
			replyPairFindings(capture(good), capture({ ...good, da2: "" })),
		).toEqual(["sessions on: da2 has no reply", expect.any(String)]);
	});
});

test("the committed captures", () => {
	expect(candidateReplyFindings(".")).toEqual([]);
});
