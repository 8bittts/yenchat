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
	DIRECT_RECORD,
	probeTestSource,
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

/** A root with the three records, the release pin and a one-file package. */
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
	const r = {
		off: {
			app,
			probe: "app-replies-off",
			sessions: { probe: "off", value: "0" },
			replies: replies(outcomes()),
		},
		on: {
			app,
			probe: "app-replies-on",
			sessions: { probe: "on", value: "1" },
			replies: replies(outcomes()),
		},
		direct: {
			package_sources_sha256: tree,
			probe_test_sha256: sha256(probeTestSource()),
			replies: replies(outcomes()),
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
