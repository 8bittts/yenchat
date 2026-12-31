import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import {
	engineRecord,
	RECORD,
	recordPrivacy,
} from "../scripts/rebuild/145-engine-answers";

// The engine of YEN 1 gave these answers, and the panes are compared with them
// once it is deleted. A case that is lost here cannot be recorded again.

interface EngineCase {
	settings: string[];
	answer: string[];
}
interface EngineRecord {
	engine: string;
	upstream_commit: string;
	yen_commit: string;
	macos: string;
	region: string;
	answers: Record<string, EngineCase>;
}

/** How many cases of each family the native tests ask for. */
const FAMILIES: [name: string, question: RegExp, cases: number][] = [
	["shell start", /^(zsh|bash|fish|elvish|nu)\b.* [01]$/, 24],
	["process", /^process LANG=.* \w+$/, 8],
	["prompt", /^prompt (zsh|bash)$/, 2],
	["voice", /^voiceover$/, 1],
	["candidate window", /^candidate window$/, 1],
	["history", /^history(-lines)? ?= \d+$/, 5],
	["defaults", /^defaults$/, 1],
	["changed settings", /^changed$/, 1],
	["setting", /^line [\s\S]+$/, 27],
	["file to open", /^file to open$/, 1],
	["command line", /^command line -.*$/, 8],
	["errors", /^errors$/, 1],
];

const isFull = (lines: unknown): boolean =>
	Array.isArray(lines) &&
	lines.length > 0 &&
	lines.every((line) => typeof line === "string" && line.trim() !== "");

function originFindings(record: EngineRecord): string[] {
	const forms: [keyof EngineRecord, RegExp][] = [
		["engine", /^\d+\.\d+\.\d+/],
		["upstream_commit", /^[0-9a-f]{40}$/],
		["yen_commit", /^[0-9a-f]{40}$/],
		["macos", /^Version \d+\.\d+.* \(Build \w+\)$/],
		["region", /^[a-z]{2}/],
	];
	return forms
		.filter(([name, form]) => !form.test(String(record[name] ?? "")))
		.map(([name]) => `no ${name}`);
}

function answerFindings(record: EngineRecord): string[] {
	const questions = Object.keys(record.answers);
	const out = questions.flatMap((question) => {
		const { settings, answer } = record.answers[question] as EngineCase;
		return [
			...(isFull(settings) ? [] : [`${question}: no settings`]),
			...(isFull(answer) ? [] : [`${question}: no answer`]),
			...(FAMILIES.some(([, form]) => form.test(question))
				? []
				: [`${question}: no family`]),
		];
	});
	for (const [name, form, cases] of FAMILIES) {
		const found = questions.filter((question) => form.test(question)).length;
		if (found !== cases) out.push(`${name}: ${found} of ${cases} cases`);
	}
	return out;
}

const findings = (record: EngineRecord): string[] => [
	...originFindings(record),
	...answerFindings(record),
];

const text = readFileSync(join(import.meta.dir, "..", RECORD), "utf8");
const committed = (): EngineRecord => JSON.parse(text);

test("the record holds each case with its settings and an answer", () => {
	expect(findings(committed())).toEqual([]);
});

test("a missing case, an empty one and an unknown origin are found", () => {
	for (const question of Object.keys(committed().answers)) {
		const lost = committed();
		delete lost.answers[question];
		expect(findings(lost), question).toHaveLength(1);
		for (const answer of [[], [""], ["x", " "]]) {
			const empty = committed();
			(empty.answers[question] as EngineCase).answer = answer;
			expect(findings(empty)).toEqual([`${question}: no answer`]);
		}
		const bare = committed();
		(bare.answers[question] as EngineCase).settings = [];
		expect(findings(bare)).toEqual([`${question}: no settings`]);
	}
	expect(findings({ ...committed(), engine: "", macos: "" })).toEqual([
		"no engine",
		"no macos",
	]);
});

test("the record names no person, no Mac and no folder of a home", () => {
	expect(recordPrivacy(text)).toEqual([]);
	expect(text).not.toMatch(/\/var\/folders\//);
	expect(recordPrivacy(`${text}/Users/somebody/x`)).toHaveLength(1);
	expect(recordPrivacy(`${text}${userInfo().username}`)).toHaveLength(1);
});

test("a run becomes the record, and refuses two answers or an unknown engine", () => {
	const { answers, engine, macos, region, ...origin } = committed();
	const about = {
		question: "about",
		settings: [`region = ${region}`],
		answer: [engine, macos],
	};
	const lines = Object.entries(answers).map(([question, given]) => ({
		question,
		...given,
	}));
	const joined = (all: (typeof about)[]) =>
		engineRecord(all, origin.upstream_commit, origin.yen_commit);
	expect(joined([...lines.toReversed(), about])).toEqual(committed());
	expect(() => joined(lines)).toThrow("which engine answered");
	expect(() => joined([...lines, about, about])).toThrow("two answers");
});

test("the process answers require the maximum file limit on each Mac", () => {
	const { answers, engine, macos, region, upstream_commit, yen_commit } =
		committed();
	const about = {
		question: "about",
		settings: [`region = ${region}`],
		answer: [engine, macos],
	};
	const processes = Object.entries(answers).filter(([q]) =>
		q.startsWith("process "),
	);
	expect(processes).toHaveLength(8);
	for (const [question, { settings, answer }] of processes) {
		expect(answer).toHaveLength(1);
		expect(answer[0]).toMatch(/ files=maximum SIGPIPE=ignored\n$/);
		for (const count of [256, 10240, 245760]) {
			const raw = [answer[0]?.replace("files=maximum", `files=${count}`) ?? ""];
			expect(() =>
				engineRecord(
					[about, { question, settings, answer: raw }],
					upstream_commit,
					yen_commit,
				),
			).toThrow("file limit");
		}
	}
});
