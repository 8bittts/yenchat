import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	sha256,
} from "../scripts/lib/rebuild-data";
import {
	fragmentDigest,
	LEFT_OUT,
	outcomeOf,
	outcomeProblems,
	privacyText,
	QUERIES,
	type Query,
	queriesDigest,
	readReplyLines,
	repliesRcFragment,
} from "../scripts/rebuild/lib/app-replies";
import {
	compareReplies,
	directProblems,
	type ReplyCause,
	readRecords,
} from "../scripts/rebuild/lib/app-replies-compare";
import {
	DIRECT_PANE,
	DIRECT_RECORD,
	PROBE_SUITE,
	parseTheme,
	probeTestSource,
	THEME_FILE,
} from "../scripts/rebuild/lib/app-replies-direct";
import { repliesFactsOf } from "../scripts/rebuild/lib/guest-replies";
import {
	APP_PROBES,
	appHomeScript,
	appWatchScript,
} from "../scripts/rebuild/lib/guest-run";
import { readSources } from "../scripts/rebuild/lib/vt-pane-run";

// The app query replies (`_docs/16-rebuild.md` → VT core replay → App query
// replies): one zsh first-prompt fragment sends each query of the list to its
// tty and reads the reply; the release in the guest and the direct pane run
// it, and 96-app-replies.ts compares the records. These tests run the
// fragment against a fake tty responder (zsh's zpty module), so the reader's
// waits and the grammar rules are tested without a terminal, and break each
// rule of the comparison on a fixture.

const REPO = join(import.meta.dir, "..");
const temp = mkdtempSync(join(tmpdir(), "yen-235-"));
afterAll(() => rmSync(temp, { recursive: true, force: true }));

const E = "\x1b";
const ST = `${E}\\`;
const hex = (s: string) => Buffer.from(s, "latin1").toString("hex");
const q = (name: string) => QUERIES.find((x) => x.name === name) as Query;

/** A plausible reply for every query, as a real terminal would send it. */
const FAKE: Record<string, string> = {
	xtversion: `${E}P>|fake 1.0${ST}`,
	da1: `${E}[?62;22c`,
	da2: `${E}[>1;10;0c`,
	da3: `${E}P!|00000000${ST}`,
	"dsr-status": `${E}[0n`,
	"dsr-cursor": `${E}[1;1R`,
	"dsr-cursor-dec": `${E}[?1;1R`,
	"mode-2026": `${E}[?2026;2$y`,
	"mode-2004": `${E}[?2004;2$y`,
	"mode-1004": `${E}[?1004;2$y`,
	"mode-1": `${E}[?1;2$y`,
	"mode-1049": `${E}[?1049;2$y`,
	"mode-2027": `${E}[?2027;2$y`,
	"mode-2031": `${E}[?2031;2$y`,
	"color-scheme": `${E}[?997;1n`,
	"kitty-keyboard": `${E}[?0u`,
	"xtgettcap-tn": `${E}P1+r544e=${hex("xterm-fake")}${ST}`,
	"xtgettcap-colors": `${E}P1+r${hex("colors")}=${hex("256")}${ST}`,
	"decrqss-sgr": `${E}P1$r0m${ST}`,
	"decrqss-margins": `${E}P1$r1;24r${ST}`,
	"decrqss-cursor-style": `${E}P1$r2 q${ST}`,
	"color-foreground": `${E}]10;rgb:ffff/ffff/ffff${ST}`,
	"color-background": `${E}]11;rgb:0000/0000/0000${ST}`,
	"color-cursor": `${E}]12;rgb:ffff/ffff/ffff${ST}`,
	"palette-1": `${E}]4;1;rgb:cc00/0000/0000\x07`,
	"kitty-graphics": `${E}_Gi=31;OK${ST}`,
	"text-area-cells": `${E}[8;24;80t`,
};

/** `$'...'` for zsh, every byte as `\xNN`. */
const zq = (s: string) =>
	`$'${[...Buffer.from(s, "latin1")].map((b) => `\\x${b.toString(16).padStart(2, "0")}`).join("")}'`;

interface Answer {
	reply: string;
	/** Seconds before the reply, or 0. */
	delay?: number;
}

/**
 * Run the fragment in an interactive zsh on a pseudo-terminal that zsh's
 * zpty module provides, answering each query the shell writes with
 * `answers[name]` (no entry: no answer). Returns the fragment's reply file.
 */
function runFake(
	answers: Record<string, Answer>,
	waits = { first: 0.4, quiet: 0.1 },
): string {
	const dir = mkdtempSync(join(temp, "fake-"));
	mkdirSync(join(dir, "zd"));
	writeFileSync(join(dir, "zd/.zshrc"), repliesRcFragment(dir, waits));
	const cases = QUERIES.map((x) => {
		const a = answers[x.name];
		const act = a
			? `${a.delay ? `sleep ${a.delay}; ` : ""}zpty -w -n p ${zq(a.reply)}`
			: ":";
		return `  if [[ $buf == *${zq(x.bytes)}* ]]; then ${act}; buf=""; continue; fi`;
	}).join("\n");
	const script = `zmodload zsh/zpty
zpty p "ZDOTDIR=${dir}/zd HISTFILE= /bin/zsh -i"
buf=""
for i in {1..1500}; do
  [[ -e "${dir}/replies-complete" ]] && break
  if zpty -rt p chunk 2>/dev/null; then buf+=$chunk; fi
${cases}
  sleep 0.01
done
zpty -d p
`;
	writeFileSync(join(dir, "responder.zsh"), script);
	const r = spawnSync("/bin/zsh", ["-f", join(dir, "responder.zsh")], {
		cwd: dir,
		env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", HOME: dir },
		encoding: "utf8",
		timeout: 60_000,
	});
	if (r.status !== 0) throw new Error(`responder exited ${r.status}`);
	if (!existsSync(join(dir, "replies-complete")))
		throw new Error("the fragment did not finish");
	return readFileSync(join(dir, "replies.txt"), "latin1");
}

describe("the query list", () => {
	test("names are unique, each fake reply matches its grammar, and no query hides inside another", () => {
		const names = QUERIES.map((x) => x.name);
		expect(new Set(names).size).toBe(names.length);
		expect(Object.keys(FAKE).sort()).toEqual([...names].sort());
		for (const x of QUERIES) {
			expect(outcomeOf(x, hex(FAKE[x.name] as string))).toEqual({
				replies: [hex(FAKE[x.name] as string)],
			});
			for (const y of QUERIES)
				if (x !== y) expect(y.bytes.includes(x.bytes)).toBe(false);
		}
	});

	test("the list covers the brief's queries and leaves out the clipboard, titles and pixels", () => {
		const names = QUERIES.map((x) => x.name);
		for (const n of [
			"xtversion",
			"da1",
			"da2",
			"da3",
			"dsr-status",
			"dsr-cursor",
			"mode-2026",
			"mode-2004",
			"mode-1004",
			"mode-1",
			"mode-1049",
			"mode-2027",
			"mode-2031",
			"kitty-keyboard",
			"xtgettcap-tn",
			"decrqss-sgr",
			"decrqss-margins",
			"decrqss-cursor-style",
			"color-foreground",
			"color-background",
			"color-cursor",
			"palette-1",
			"kitty-graphics",
			"text-area-cells",
		])
			expect(names).toContain(n);
		for (const x of QUERIES) {
			expect(x.bytes.startsWith(`${E}]52`)).toBe(false);
			for (const ps of ["14", "15", "16", "19", "20", "21"])
				expect(x.bytes).not.toBe(`${E}[${ps}t`);
		}
		const left = LEFT_OUT.map((l) => l.query).join("\n");
		for (const word of ["OSC 52", "title", "pixels"])
			expect(left).toContain(word);
	});
});

describe("the reader and the grammar", () => {
	test("a reply that is not a sequence of grammar matches keeps only its class and length", () => {
		expect(outcomeOf(q("da1"), hex(`${E}[?62;22c${E}[?62;22c`))).toEqual({
			replies: [hex(`${E}[?62;22c`), hex(`${E}[?62;22c`)],
		});
		expect(outcomeOf(q("da1"), hex(`${E}[?62;22cX`))).toEqual({
			class: "unmatched",
			bytes: 10,
		});
		expect(outcomeOf(q("xtversion"), hex(`${E}P>|\x01${ST}`))).toEqual({
			class: "unmatched",
			bytes: 7,
		});
		expect(outcomeOf(q("da1"), "none")).toEqual({ replies: [] });
		expect(() => outcomeOf(q("da1"), "1b5")).toThrow("not hex");
	});

	test("bytes before a reply are not skipped", () => {
		expect(outcomeOf(q("dsr-status"), hex(`X${E}[0n`))).toEqual({
			class: "unmatched",
			bytes: 5,
		});
		expect(outcomeOf(q("da1"), hex(`${E}[?62;22cX${E}[?62;22c`))).toEqual({
			class: "unmatched",
			bytes: 19,
		});
	});

	test("a record's outcome is one reply per entry, or a class and a count and nothing else", () => {
		const da1 = q("da1");
		const one = hex(`${E}[?62;22c`);
		expect(outcomeProblems(da1, { replies: [one, one] })).toEqual([]);
		expect(outcomeProblems(da1, { class: "unmatched", bytes: 9 })).toEqual([]);
		expect(outcomeProblems(da1, { replies: [`${one}${one}`] })).toEqual([
			"da1: a reply does not match its grammar",
		]);
		expect(outcomeProblems(da1, { replies: ["1b5"] })).toEqual([
			"da1: a reply is not hex",
		]);
		expect(outcomeProblems(da1, { replies: [7] })).toEqual([
			"da1: a reply is not hex",
		]);
		expect(outcomeProblems(da1, { replies: [one], raw: "x" })).toEqual([
			"da1: no reply list",
		]);
		const bad = ['da1: a class outcome is not "unmatched" with a byte count'];
		expect(outcomeProblems(da1, { class: "unmatched", bytes: 0 })).toEqual(bad);
		expect(outcomeProblems(da1, { class: "title", bytes: 9 })).toEqual(bad);
		expect(
			outcomeProblems(da1, { class: "unmatched", bytes: 9, raw: one }),
		).toEqual(bad);
		expect(outcomeProblems(da1, null)).toEqual(["da1: no outcome"]);
	});

	test("the text a privacy scan reads holds every reply as bytes", () => {
		const text = privacyText("RECORD", {
			xtversion: { replies: [hex(`${E}P>|name 1.0${ST}`)] },
			da1: { replies: [hex(`${E}[?62c`), hex(`${E}[?1c`)] },
			da3: { replies: [] },
			"dsr-status": { class: "unmatched", bytes: 4 },
			broken: { replies: ["zz", 7] },
			none: null,
		});
		expect(text.split("\n")).toEqual([
			"RECORD",
			`${E}P>|name 1.0${ST}`,
			`${E}[?62c`,
			`${E}[?1c`,
		]);
		expect(privacyText("RECORD", undefined)).toBe("RECORD");
		// Both writers of a reply record scan that text, not the record alone.
		for (const [file, call] of [
			[
				"scripts/rebuild/28-guest-run.ts",
				"privacyText(record, replies?.replies.outcomes)",
			],
			["scripts/rebuild/96-app-replies.ts", "privacyText(record, outcomes)"],
		] as const)
			expect(readFileSync(join(REPO, file), "utf8")).toContain(call);
	});

	test("the fragment refuses an unsafe folder, a wait out of range and a query name that is not a plain word", () => {
		expect(() => repliesRcFragment("/tmp/a b")).toThrow("unsafe folder");
		expect(() => repliesRcFragment('/tmp/a";x')).toThrow("unsafe folder");
		expect(() => repliesRcFragment("/d", { first: 0, quiet: 0.1 })).toThrow(
			"bad reader wait",
		);
		expect(() => repliesRcFragment("/d", { first: 1, quiet: 11 })).toThrow(
			"bad reader wait",
		);
		QUERIES.push({ name: "Bad Name", asks: "", bytes: "x", grammar: /x/y });
		try {
			expect(() => repliesRcFragment("/d")).toThrow("bad query name");
		} finally {
			QUERIES.pop();
		}
	});

	test("the reply file needs one line of the right shape per query", () => {
		const full = QUERIES.map((x) => `${x.name} none`).join("\n");
		expect(Object.keys(readReplyLines(full)).length).toBe(QUERIES.length);
		expect(() => readReplyLines(full.replace(/^da2 none\n/m, ""))).toThrow(
			"da2 has no line",
		);
		expect(() => readReplyLines(`${full}\nda2 none`)).toThrow("two lines");
		expect(() => readReplyLines(`${full}\nnot-a-query none`)).toThrow(
			"names no query",
		);
		expect(() => readReplyLines(full.replace("da2 none", "da2 1bZZ"))).toThrow(
			"another shape",
		);
	});

	test("against a fake tty: prompt, late, doubled, malformed and missing replies", () => {
		const answers: Record<string, Answer> = Object.fromEntries(
			QUERIES.map((x) => [x.name, { reply: FAKE[x.name] as string }]),
		);
		// No answer at all: the reader gives up after the first wait.
		Reflect.deleteProperty(answers, "kitty-graphics");
		Reflect.deleteProperty(answers, "da3");
		// An answer within the first wait is read.
		answers.da2 = { reply: FAKE.da2 as string, delay: 0.2 };
		// Two answers back to back are both kept.
		answers.da1 = { reply: `${FAKE.da1}${FAKE.da1}` };
		// Bytes outside the grammar keep only a class and a length.
		answers["dsr-status"] = { reply: `${E}[0nGARBAGE` };
		const out = readReplyLines(runFake(answers));
		expect(out["kitty-graphics"]).toEqual({ replies: [] });
		expect(out.da3).toEqual({ replies: [] });
		expect(out.da2).toEqual({ replies: [hex(FAKE.da2 as string)] });
		expect(out.da1).toEqual({
			replies: [hex(FAKE.da1 as string), hex(FAKE.da1 as string)],
		});
		expect(out["dsr-status"]).toEqual({ class: "unmatched", bytes: 11 });
		expect(out.xtversion).toEqual({ replies: [hex(FAKE.xtversion as string)] });
		expect(out["text-area-cells"]).toEqual({
			replies: [hex(FAKE["text-area-cells"] as string)],
		});
	}, 60_000);

	test("against a fake tty: a reply later than the first wait is not read as the query's", () => {
		const answers: Record<string, Answer> = Object.fromEntries(
			QUERIES.map((x) => [x.name, { reply: FAKE[x.name] as string }]),
		);
		answers.xtversion = { reply: FAKE.xtversion as string, delay: 0.8 };
		const out = readReplyLines(runFake(answers, { first: 0.3, quiet: 0.1 }));
		expect(out.xtversion).toEqual({ replies: [] });
	}, 60_000);
});

describe("the reply probes in the guest", () => {
	test("two release-only probes, sessions off and on, install the fragment and print only counts", () => {
		expect(APP_PROBES["app-replies-off"]).toEqual({
			folder: "home",
			sidebar: "default",
			sessions: false,
			replies: true,
		});
		expect(APP_PROBES["app-replies-on"]?.sessions).toBe(true);
		for (const [name, spec] of Object.entries(APP_PROBES)) {
			const script = appHomeScript(name);
			expect(spawnSync("/bin/sh", ["-n"], { input: script }).status).toBe(0);
			expect(script.includes("_yen_probe_replies")).toBe(spec.replies === true);
		}
		const watch = appWatchScript();
		expect(watch).toContain("replies_complete=");
		expect(watch).not.toContain('replies.txt"\n');
		const source = readFileSync(
			join(REPO, "scripts/rebuild/28-guest-run.ts"),
			"utf8",
		);
		expect(source).toContain("!APP_PROBES[n]?.replies");
	});

	test("the facts need the sessions read-back, a finished fragment and every line", () => {
		const spec = APP_PROBES["app-replies-on"] as (typeof APP_PROBES)[string];
		const home = new Map([
			["sessions_type", "boolean"],
			["sessions_value", "1"],
		]);
		const watched = new Map([
			["replies_started", "yes"],
			["replies_complete", "yes"],
			["replies_lines", String(QUERIES.length)],
		]);
		const text = QUERIES.map(
			(x) => `${x.name} ${hex(FAKE[x.name] as string)}`,
		).join("\n");
		const facts = repliesFactsOf(watched, home, spec, text);
		expect(facts.sessions).toEqual({ probe: "on", value: "1" });
		expect(facts.replies.queries_sha256).toBe(queriesDigest());
		expect(() =>
			repliesFactsOf(
				watched,
				new Map([...home, ["sessions_value", "0"]]),
				spec,
				text,
			),
		).toThrow("sessions preference");
		expect(() =>
			repliesFactsOf(
				new Map([...watched, ["replies_complete", "no"]]),
				home,
				spec,
				text,
			),
		).toThrow("did not finish");
		expect(() =>
			repliesFactsOf(
				new Map([...watched, ["replies_lines", "3"]]),
				home,
				spec,
				text,
			),
		).toThrow("lines");
		expect(() => repliesFactsOf(watched, home, spec, null)).toThrow(
			"not copied",
		);
		expect(() =>
			repliesFactsOf(
				watched,
				new Map([...home, ["sessions_type", "string"]]),
				spec,
				text,
			),
		).toThrow("sessions preference");
		expect(() =>
			repliesFactsOf(
				new Map([...watched, ["replies_started", "no"]]),
				home,
				spec,
				text,
			),
		).toThrow("never ran");
	});
});

// ---- The comparison's rules on fixtures -------------------------------------

const PIN = JSON.parse(
	readFileSync(join(REPO, "rebuild/reference.json"), "utf8"),
).release as { version: string; sha256: string };

function outcomes(edit: Record<string, string> = {}) {
	return Object.fromEntries(
		QUERIES.map((x) => [
			x.name,
			{ replies: [hex(edit[x.name] ?? (FAKE[x.name] as string))] },
		]),
	);
}

const replies = (o: ReturnType<typeof outcomes>) => ({
	fragment_sha256: fragmentDigest(),
	outcomes: o,
	queries_sha256: queriesDigest(),
	reader_waits: { first: 2, quiet: 0.3 },
});

const ARCHIVE = "a".repeat(64);
const DAEMON = "zmx-0123456789abcdef";

/** A root with the three records, the release pin, the library pin and a one-file package. */
function fixtureRoot(
	edit: (r: {
		off: Record<string, unknown>;
		on: Record<string, unknown>;
		direct: Record<string, unknown>;
	}) => void = () => undefined,
): string {
	const root = mkdtempSync(join(temp, "root-"));
	mkdirSync(join(root, "rebuild/guest/probes"), { recursive: true });
	mkdirSync(join(root, "rebuild/vt-replies"), { recursive: true });
	mkdirSync(join(root, "yen-vt/Sources"), { recursive: true });
	cpSync(
		join(REPO, "rebuild/reference.json"),
		join(root, "rebuild/reference.json"),
	);
	writeFileSync(join(root, "yen-vt/Sources/A.swift"), "let a = 1\n");
	const tree = sha256(canonicalJson(readSources(root, "yen-vt")));
	const app = { source: "release", version: PIN.version, sha256: PIN.sha256 };
	writeFileSync(
		join(root, "yen-vt/vt-inputs.json"),
		JSON.stringify({ xcframework: { sha256: ARCHIVE } }),
	);
	const r = {
		off: {
			app: { ...app, tree: "login,zsh,zsh,bash" },
			probe: "app-replies-off",
			sessions: { probe: "off", value: "0" },
			replies: replies(outcomes()),
		},
		on: {
			app: { ...app, tree: `login,${DAEMON},${DAEMON},zsh,zsh,bash` },
			probe: "app-replies-on",
			sessions: { probe: "on", value: "1" },
			replies: replies(outcomes()),
		},
		direct: {
			artifact: { xcframework_sha256: ARCHIVE },
			package_sources_sha256: tree,
			pane: DIRECT_PANE,
			probe_test_sha256: sha256(probeTestSource()),
			replies: replies(outcomes()),
			test: { exit: 0, passed: 1, suite: PROBE_SUITE },
		},
	};
	edit(r);
	writeFileSync(
		join(root, "rebuild/guest/probes/x-off.json"),
		canonicalJson(r.off),
	);
	writeFileSync(
		join(root, "rebuild/guest/probes/x-on.json"),
		canonicalJson(r.on),
	);
	writeFileSync(join(root, DIRECT_RECORD), canonicalJson(r.direct));
	return root;
}

const FORBID = ["fixture-guest-host"];
const problemsOf = (root: string, causes: ReplyCause[] = []) => {
	const records = readRecords(root);
	return [
		...directProblems(root, records, FORBID),
		...compareReplies(records, causes).problems,
	];
};

describe("96 --check rules", () => {
	test("the clean fixture has no problem", () => {
		expect(problemsOf(fixtureRoot())).toEqual([]);
		expect(machinePrivacyContext()).toBeDefined();
	});

	test("a record that is not the pinned 1.313 release fails", () => {
		const root = fixtureRoot((r) => {
			(r.on.app as Record<string, unknown>).version = "1.312";
		});
		expect(problemsOf(root).join("\n")).toContain("not the pinned release");
	});

	test("a query in the list with no line in a record fails", () => {
		const root = fixtureRoot((r) => {
			const rep = r.direct.replies as { outcomes: Record<string, unknown> };
			Reflect.deleteProperty(rep.outcomes, "palette-1");
		});
		expect(problemsOf(root).join("\n")).toContain("palette-1 has no line");
	});

	test("a reply that does not match its grammar fails", () => {
		const root = fixtureRoot((r) => {
			const rep = r.off.replies as { outcomes: Record<string, unknown> };
			rep.outcomes.da2 = { replies: [hex(`${E}[>1;10;0cX`)] };
		});
		expect(problemsOf(root).join("\n")).toContain(
			"da2: a reply does not match its grammar",
		);
	});

	test("a difference with no cause fails, and its cause clears it", () => {
		const root = fixtureRoot((r) => {
			r.direct.replies = replies(outcomes({ xtversion: `${E}P>|other${ST}` }));
		});
		expect(problemsOf(root).join("\n")).toContain(
			"xtversion: the direct-off difference has no cause",
		);
		const cause: ReplyCause = {
			id: "fixture-version",
			pair: "direct-off",
			queries: ["xtversion"],
			kind: "release-version",
			explanation: "fixture",
		};
		expect(problemsOf(root, [cause])).toEqual([]);
	});

	test("a cause that explains no difference fails", () => {
		const cause: ReplyCause = {
			id: "fixture-stale",
			pair: "on-off",
			queries: ["da1"],
			kind: "zmx-answer",
			explanation: "fixture",
		};
		expect(problemsOf(fixtureRoot(), [cause]).join("\n")).toContain(
			"fixture-stale: explains no difference",
		);
	});

	test("a direct record of other package sources than the tree's fails", () => {
		const root = fixtureRoot((r) => {
			r.direct.package_sources_sha256 = "0".repeat(64);
		});
		expect(problemsOf(root).join("\n")).toContain("other package sources");
	});

	test("a record made with another query list or another fragment fails", () => {
		const list = fixtureRoot((r) => {
			(r.off.replies as Record<string, unknown>).queries_sha256 = "0".repeat(
				64,
			);
		});
		expect(problemsOf(list)).toEqual([
			"rebuild/guest/probes/x-off.json: made with another query list",
		]);
		const fragment = fixtureRoot((r) => {
			(r.direct.replies as Record<string, unknown>).fragment_sha256 =
				"0".repeat(64);
		});
		expect(problemsOf(fragment)).toEqual([
			`${DIRECT_RECORD}: made with another fragment`,
		]);
	});

	test("a name outside the query list fails", () => {
		const root = fixtureRoot((r) => {
			const rep = r.on.replies as { outcomes: Record<string, unknown> };
			rep.outcomes["title-report"] = { replies: [] };
		});
		expect(problemsOf(root)).toEqual([
			"rebuild/guest/probes/x-on.json: title-report is not in the query list",
		]);
	});

	test("a reference record of a built app, of another digest or of the other sessions preference fails", () => {
		const built = fixtureRoot((r) => {
			r.off.app = { ...(r.off.app as object), source: "built" };
		});
		expect(problemsOf(built)).toEqual([
			`rebuild/guest/probes/x-off.json: not the pinned release ${PIN.version}`,
		]);
		const digest = fixtureRoot((r) => {
			r.off.app = { ...(r.off.app as object), sha256: "0".repeat(64) };
		});
		expect(problemsOf(digest)).toEqual([
			`rebuild/guest/probes/x-off.json: not the pinned release ${PIN.version}`,
		]);
		const sessions = fixtureRoot((r) => {
			r.on.sessions = { probe: "on", value: "0" };
		});
		expect(problemsOf(sessions)).toEqual([
			"rebuild/guest/probes/x-on.json: sessions 0 is not on",
		]);
	});

	test("the sessions-on record is held to the grammar too", () => {
		const root = fixtureRoot((r) => {
			const rep = r.on.replies as { outcomes: Record<string, unknown> };
			rep.outcomes.da2 = { replies: [hex(`${E}[>1;10;0cX`)] };
		});
		expect(problemsOf(root)).toEqual([
			"rebuild/guest/probes/x-on.json: da2: a reply does not match its grammar",
			"da2: the on-off difference has no cause",
		]);
	});

	test("a direct record made with another probe test fails", () => {
		const root = fixtureRoot((r) => {
			r.direct.probe_test_sha256 = "0".repeat(64);
		});
		expect(problemsOf(root)).toEqual([
			`${DIRECT_RECORD}: made with another probe test`,
		]);
	});

	test("a direct record of another pane than the probe starts, or of a probe test that did not pass, fails", () => {
		const pane = `${DIRECT_RECORD}: not the pane the probe starts`;
		const otherTheme = fixtureRoot((r) => {
			r.direct.pane = { ...DIRECT_PANE, theme: "themes/Other" };
		});
		expect(problemsOf(otherTheme)).toEqual([pane]);
		const noPane = fixtureRoot((r) => {
			r.direct.pane = undefined;
		});
		expect(problemsOf(noPane)).toEqual([pane]);
		const test = `${DIRECT_RECORD}: the probe test did not pass`;
		for (const run of [
			{ exit: 1, passed: 1, suite: PROBE_SUITE },
			{ exit: 0, passed: 0, suite: PROBE_SUITE },
			{ exit: 0, passed: 1, suite: "AnotherSuite" },
			undefined,
		]) {
			const root = fixtureRoot((r) => {
				r.direct.test = run;
			});
			expect(problemsOf(root)).toEqual([test]);
		}
	});

	test("two records of one probe, or no direct record, fail", () => {
		const two = fixtureRoot();
		cpSync(
			join(two, "rebuild/guest/probes/x-off.json"),
			join(two, "rebuild/guest/probes/y-off.json"),
		);
		expect(problemsOf(two)).toContain(
			"2 committed app-replies-off records, not 1",
		);
		const none = fixtureRoot();
		rmSync(join(none, DIRECT_RECORD));
		expect(problemsOf(none)).toContain(`${DIRECT_RECORD} is missing`);
	});

	test("a difference between sessions on and off needs its own cause", () => {
		const root = fixtureRoot((r) => {
			r.on.replies = replies(outcomes({ xtversion: `${E}P>|other${ST}` }));
		});
		expect(problemsOf(root)).toEqual([
			"xtversion: the on-off difference has no cause",
		]);
		const direct: ReplyCause = {
			id: "fixture-direct",
			pair: "direct-off",
			queries: ["xtversion"],
			kind: "release-version",
			explanation: "fixture",
		};
		expect(problemsOf(root, [direct])).toEqual([
			"xtversion: the on-off difference has no cause",
			"fixture-direct: explains no difference",
		]);
	});

	test("two causes for one difference, an undeclared kind, a finding with no fix and a cause that names more queries than differ fail", () => {
		const root = fixtureRoot((r) => {
			r.direct.replies = replies(outcomes({ xtversion: `${E}P>|other${ST}` }));
		});
		const cause = (over: Partial<ReplyCause>): ReplyCause => ({
			id: "fixture-a",
			pair: "direct-off",
			queries: ["xtversion"],
			kind: "release-version",
			explanation: "fixture",
			...over,
		});
		expect(problemsOf(root, [cause({}), cause({ id: "fixture-b" })])).toEqual([
			"xtversion: the direct-off difference has two causes",
			"fixture-b: explains no difference",
		]);
		expect(
			problemsOf(root, [cause({ kind: "guess" as ReplyCause["kind"] })]),
		).toEqual(["fixture-a: kind guess is not declared"]);
		expect(problemsOf(root, [cause({ kind: "finding" })])).toEqual([
			"fixture-a: a finding names no change that would close it",
		]);
		expect(
			problemsOf(root, [cause({ queries: ["xtversion", "da1"] })]),
		).toEqual([
			"fixture-a: explains 1 differences, not one per query it names",
		]);
	});

	test("a private name inside a reply's bytes fails, though the record holds the reply as hex", () => {
		const reply = `${E}P>|fixture-guest-host 1.0${ST}`;
		const root = fixtureRoot((r) => {
			for (const side of [r.off, r.on, r.direct])
				side.replies = replies(outcomes({ xtversion: reply }));
		});
		expect(readFileSync(join(root, DIRECT_RECORD), "utf8")).not.toContain(
			"fixture-guest-host",
		);
		expect(problemsOf(root)).toEqual([
			"rebuild/guest/probes/x-off.json: private token (forbidden name)",
			"rebuild/guest/probes/x-on.json: private token (forbidden name)",
			`${DIRECT_RECORD}: private token (forbidden name)`,
		]);
	});

	test("the sessions-on record must name the session daemon in the app's process tree, and the sessions-off record must not", () => {
		const off = "rebuild/guest/probes/x-off.json";
		const on = "rebuild/guest/probes/x-on.json";
		const noDaemon = fixtureRoot((r) => {
			r.on.app = { ...(r.on.app as object), tree: "login,zsh,zsh" };
		});
		expect(problemsOf(noDaemon)).toEqual([
			`${on}: the app's process tree names no session daemon`,
		]);
		const daemon = fixtureRoot((r) => {
			r.off.app = { ...(r.off.app as object), tree: `login,${DAEMON},zsh` };
		});
		expect(problemsOf(daemon)).toEqual([
			`${off}: the app's process tree names a session daemon`,
		]);
		const noShell = fixtureRoot((r) => {
			r.off.app = { ...(r.off.app as object), tree: "login" };
		});
		expect(problemsOf(noShell)).toEqual([
			`${off}: the app's process tree names no pane shell`,
		]);
		const noTree = fixtureRoot((r) => {
			r.on.app = { ...(r.on.app as object), tree: undefined };
		});
		expect(problemsOf(noTree)).toEqual([
			`${on}: the app's process tree names no pane shell`,
			`${on}: the app's process tree names no session daemon`,
		]);
	});

	test("a direct record made with another library archive than the tree pins fails", () => {
		const reason = `${DIRECT_RECORD}: made with another library archive than yen-vt/vt-inputs.json pins`;
		const other = fixtureRoot((r) => {
			r.direct.artifact = { xcframework_sha256: "b".repeat(64) };
		});
		expect(problemsOf(other)).toEqual([reason]);
		const none = fixtureRoot((r) => {
			Reflect.deleteProperty(r.direct, "artifact");
		});
		expect(problemsOf(none)).toEqual([reason]);
		// A tree that pins no archive backs no record, even one that names none.
		writeFileSync(join(none, "yen-vt/vt-inputs.json"), "{}");
		expect(problemsOf(none)).toEqual([reason]);
	});

	test("a private token in a record fails", () => {
		const root = fixtureRoot((r) => {
			r.off.note = "ran on fixture-guest-host";
		});
		expect(problemsOf(root).join("\n")).toContain("private token");
	});
});

describe("the committed records", () => {
	test("96 --check passes on the committed records", () => {
		const r = spawnSync(
			"bun",
			[join(REPO, "scripts/rebuild/96-app-replies.ts"), "--check"],
			{
				cwd: REPO,
				env: {
					NODE_ENV: "test",
					PATH: process.env.PATH ?? "/usr/bin:/bin",
					HOME: temp,
				},
				encoding: "utf8",
			},
		);
		expect(r.stderr).toBe("");
		expect(r.stdout).toContain("RAN|app-replies|");
		expect(r.status).toBe(0);
	});
});

describe("the direct probe's theme", () => {
	const text = readFileSync(join(REPO, THEME_FILE), "utf8");

	test("the theme file is the one the app writes into a config with no theme", () => {
		expect(THEME_FILE).toBe("yen-terminal/customizations/themes/YEN");
		expect(DIRECT_PANE.theme).toBe(THEME_FILE);
		const repair = readFileSync(
			join(
				REPO,
				"yen-terminal/overlays/macos/Sources/Features/Settings/ThemeConfigRepair.swift",
			),
			"utf8",
		);
		expect(repair).toContain('static let defaultThemeName = "YEN"');
	});

	test("its colors are the ones 1.313 answered in the guest", () => {
		const theme = parseTheme(text);
		const outcomes = JSON.parse(
			readFileSync(
				join(REPO, "rebuild/guest/probes/ar-replies-off.json"),
				"utf8",
			),
		).replies.outcomes as Record<string, { replies: string[] }>;
		const reply = (q: string) =>
			Buffer.from(outcomes[q]?.replies[0] ?? "", "hex").toString("latin1");
		// 1.313 reports each 8-bit channel doubled to 16 bits.
		const rgb = (hex: string) =>
			`rgb:${[0, 2, 4].map((i) => hex.slice(i, i + 2).repeat(2)).join("/")}`;
		expect(reply("color-foreground")).toContain(`]10;${rgb(theme.foreground)}`);
		expect(reply("color-background")).toContain(`]11;${rgb(theme.background)}`);
		expect(reply("color-cursor")).toContain(`]12;${rgb(theme.cursor ?? "")}`);
		expect(reply("palette-1")).toContain(`]4;1;${rgb(theme.palette[1] ?? "")}`);
	});

	test("the probe passes the theme file's colors to the pane", () => {
		const src = probeTestSource();
		expect(src).toContain("theme: PaneTheme(");
		expect(src).toContain(
			"background: RGBColor(red: 0x26, green: 0x2b, blue: 0x36)",
		);
		expect(src).toContain(
			"cursor: RGBColor(red: 0xff, green: 0x51, blue: 0x00)",
		);
		expect(src).toContain("1: RGBColor(red: 0xe0, green: 0x6c, blue: 0x75)");
		expect(src).toContain("15: RGBColor(red: 0xff, green: 0xff, blue: 0xff)");
	});

	test("a changed theme file changes the probe, so 96 --check asks for a new direct run", () => {
		expect(probeTestSource(text)).toBe(probeTestSource());
		expect(
			sha256(probeTestSource(text.replace("#262b36", "#262b37"))),
		).not.toBe(sha256(probeTestSource(text)));
	});

	test("a theme without a foreground or background, or with a bad color or palette index, is refused", () => {
		expect(() => parseTheme(text.replace(/^background = .*$/m, ""))).toThrow(
			"the theme names no background",
		);
		expect(() => parseTheme(text.replace(/^foreground = .*$/m, ""))).toThrow(
			"the theme names no foreground",
		);
		expect(() =>
			parseTheme(text.replace("foreground = #ffffff", "foreground = #fff")),
		).toThrow("foreground: #fff is not a #rrggbb color");
		expect(() => parseTheme(`${text}\npalette = 256=#000000\n`)).toThrow(
			"palette index 256 is outside 0 to 255",
		);
		expect(parseTheme(text.replace(/^cursor-color = .*$/m, "")).cursor).toBe(
			null,
		);
		expect(() =>
			parseTheme(
				text.replace("foreground = #ffffff", "foreground = #ffffff00"),
			),
		).toThrow("foreground: #ffffff00 is not a #rrggbb color");
		expect(() => parseTheme(`${text}\npalette = red\n`)).toThrow(
			"palette: red is not N=#rrggbb",
		);
	});

	test("a theme's colors are read in lower case, and a theme with no palette passes an empty one", () => {
		const plain = "foreground = #FFFFFF\nbackground = #0A0B0C\n";
		expect(parseTheme(plain)).toEqual({
			foreground: "ffffff",
			background: "0a0b0c",
			cursor: null,
			palette: {},
		});
		const src = probeTestSource(plain);
		expect(src).toContain(
			"background: RGBColor(red: 0x0a, green: 0x0b, blue: 0x0c), cursor: nil, palette: [:])",
		);
	});
});
