// Join the answers that the engine gave to the `record` tests of the app into
// yen-terminal/overlays/macos/Tests/Terminal/EngineAnswers.json. The panes are
// compared with that record after the engine is deleted.
//
// Usage: bun scripts/rebuild/135-vt-app-tests.ts <release-dir> <audit-dir> 'record[A-Z]'
//        bun scripts/rebuild/145-engine-answers.ts <run folder in the audit-dir>
//
// `tests/803` refuses a record with a lost or empty case.

import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	type Finding,
	machinePrivacyContext,
	privacyFindings,
} from "../lib/rebuild-data";
import { git, REPO_ROOT } from "./lib/host";

export const RECORD =
	"yen-terminal/overlays/macos/Tests/Terminal/EngineAnswers.json";

/** Names of a person, a Mac or a home. The tests' own home is ROOT/home. */
export const recordPrivacy = (text: string): Finding[] =>
	privacyFindings(
		text.replaceAll("ROOT/home", "HOME"),
		RECORD,
		machinePrivacyContext(),
	);

interface Line {
	question: string;
	settings: string[];
	answer: string[];
}

/** Every line that the suites of one run wrote. */
function recordedLines(run: string): Line[] {
	const homes = join(run, "app-home");
	return readdirSync(homes)
		.map((suite) => join(homes, suite, "answers.jsonl"))
		.filter((file) => existsSync(file))
		.flatMap((file) => readFileSync(file, "utf8").trim().split("\n"))
		.map((line) => JSON.parse(line) as Line);
}

export function engineRecord(lines: Line[], upstream: string, commit: string) {
	const cases = new Map(lines.map((line) => [line.question, line]));
	assert.equal(cases.size, lines.length, "A question has two answers");
	const about = cases.get("about");
	assert(about, "The run did not record which engine answered");
	cases.delete("about");
	for (const { question, answer } of cases.values()) {
		if (question.startsWith("process ")) {
			assert(
				answer.length === 1 &&
					/^LANG=\S+ locale=\S+ files=maximum SIGPIPE=ignored\n$/.test(
						answer[0] ?? "",
					),
				`${question}: expected the maximum file limit`,
			);
		}
	}
	const sorted = [...cases.values()].sort((a, b) =>
		a.question < b.question ? -1 : 1,
	);
	return {
		engine: about.answer[0],
		upstream_commit: upstream,
		yen_commit: commit,
		macos: about.answer[1],
		region: about.settings[0]?.replace("region = ", ""),
		answers: Object.fromEntries(
			sorted.map(({ question, settings, answer }) => [
				question,
				{ settings, answer },
			]),
		),
	};
}

if (import.meta.main) {
	const [run, ...extra] = process.argv.slice(2);
	assert(run && extra.length === 0, "Expected <run folder>");
	const baseline = readFileSync(
		join(REPO_ROOT, "yen-terminal/.ghostty-baseline"),
		"utf8",
	);
	const upstream = /^upstream_commit=([0-9a-f]{40})$/m.exec(baseline)?.[1];
	assert(upstream, "The baseline names no upstream commit");
	const record = engineRecord(
		recordedLines(run),
		upstream,
		git(["rev-parse", "HEAD"], REPO_ROOT),
	);
	const text = `${JSON.stringify(record, null, "\t")}\n`;
	assert.deepEqual(recordPrivacy(text), []);
	writeFileSync(join(REPO_ROOT, RECORD), text);
	console.log(`RAN|engine-answers|cases=${Object.keys(record.answers).length}`);
}
