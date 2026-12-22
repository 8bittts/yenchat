import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { canonicalJson } from "../scripts/lib/rebuild-data";
import { privateTokenFindings } from "../scripts/rebuild/17-guest-evaluation";
import { expectOf } from "../scripts/rebuild/119-guest-tests";
import {
	CONTROL_FAILS,
	GT_FILES,
	recordFrom,
} from "../scripts/rebuild/lib/guest-tests";
import { simulated } from "./fixtures/guest-tests-record";

// `119-guest-tests.ts` keeps the name of each test that ran in the guest, and
// some names quote an address, a host or an account the test made up. A
// record may hold none (`_docs/16-rebuild.md` → Reference runs in the guest),
// so they go when the report is read, and the results stay. Every address and
// name below is invented.

const PRIVACY = { hostNames: [], userNames: [] };
const GUEST = ["guestuser", "Guest-Mac"];
const SAMPLE: [name: string, kept: string][] = [
	['accepts the target "192.0.2.17"', 'accepts the target "<address>"'],
	[
		"refuses 2001:db8:0:0:0:0:0:0:0:1 before ssh",
		"refuses <address> before ssh",
	],
	["accepts 2001:db8:a1e0::53", "accepts <address>"],
	["reads fe80::1 as an address", "reads <address> as an address"],
	["accepts mini.example.ts.net as a host", "accepts <host> as a host"],
	[
		"dev.name@mini.example.lan: Permission denied (password).",
		"<user>@<host>: Permission denied (password).",
	],
	[
		'refuses "dev@-oProxyCommand=sh" and "-dev@mini"',
		'refuses "<user>@<host>=sh" and "<user>@<host>"',
	],
	["runs as guestuser on guest-mac", "runs as <name> on <name>"],
	["exits 16 at 10:42 with 3 of 4", "exits 16 at 10:42 with 3 of 4"],
];
const xmlText = (s: string) =>
	s.replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

/** The steps' output of a run whose first file reports these names; the 4th test fails. */
function seen(names: string[]): Record<string, Record<string, string>> {
	const files = Object.keys(GT_FILES);
	const xml = `<testsuites>${names
		.map((name, i) =>
			i === 3
				? `<testcase name="${xmlText(name)}" classname="remote"><failure /></testcase>`
				: `<testcase name="${xmlText(name)}" classname="remote" />`,
		)
		.join("")}</testsuites>`;
	return {
		"gt-tests": Object.fromEntries(
			files.flatMap((f, i) => [
				[`file.${i + 1}`, f],
				[`file.${i + 1}.exit`, i === 0 ? "1" : "0"],
				[`file.${i + 1}.seconds`, "5"],
			]),
		),
		"gt-collect": { "junit.1": Buffer.from(xml).toString("base64") },
	};
}

const inputs = () => {
	const r = simulated("gt-candidate", expectOf(join(import.meta.dir, "..")));
	return { candidate: r.candidate, tools: r.tools };
};

describe("the test names a guest record keeps", () => {
	const record = recordFrom(
		"gt-candidate",
		seen(SAMPLE.map(([name]) => name)),
		inputs(),
		GUEST,
	);
	const text = canonicalJson(record);

	test("hold no address, host, account or guest name", () => {
		const forbid = GUEST;
		// The sample is one the record is refused for as it was captured.
		const captured = SAMPLE.map(([name]) => name).join("\n");
		expect(
			[
				...new Set(
					privateTokenFindings(captured, { privacy: PRIVACY, forbid }).map(
						(f) => f.problem,
					),
				),
			].sort(),
		).toEqual([
			"IP address",
			"email address",
			"forbidden name",
			"host name",
			"user at host",
		]);
		expect(privateTokenFindings(text, { privacy: PRIVACY, forbid })).toEqual(
			[],
		);
	});

	test("keep the rest of the name, the order and every result", () => {
		expect(record.files[0]?.tests).toEqual(
			SAMPLE.map(([, kept], i) => ({
				name: `remote > ${kept}`,
				result: i === 3 ? ("failed" as const) : ("passed" as const),
			})),
		);
	});

	test("still name the tests the control must fail", () => {
		const r = recordFrom("gt-control", seen(CONTROL_FAILS), inputs(), GUEST);
		expect(r.files[0]?.tests.map((t) => t.name)).toEqual(
			CONTROL_FAILS.map((name) => `remote > ${name}`),
		);
	});
});

describe("the private token scan", () => {
	const problems = (s: string) =>
		privateTokenFindings(s, { privacy: PRIVACY, forbid: [] }).map(
			(f) => f.problem,
		);

	test("finds an IPv6 address written with ::", () => {
		for (const address of ["2001:db8:a1e0::53", "fe80::1", "2001:db8::1:2"])
			expect([address, problems(`peer ${address} answered`)]).toEqual([
				address,
				["IP address"],
			]);
	});

	test("does not take a time, a digest or a scope operator for an address", () => {
		for (const s of [
			"10:42:07",
			"sha256:80d55df58feed44b66ee10956c61c68dea773",
			"std::vector",
			"a::b",
		])
			expect([s, problems(s)]).toEqual([s, []]);
	});
});
