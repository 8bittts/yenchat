// A signature record is XML, so a sealed file's name and a link's target are
// written with character references: the theme "Moss & Ember" is sealed as
// `Moss &amp; Ember` (`_docs/16-rebuild.md` → Candidate root → Second build).
// `sealedFiles` names each sealed file by its real name, so the later build's
// receipt and its record name one file. A reference it does not know makes
// the list unreadable, and an unreadable list proves nothing.

import { describe, expect, test } from "bun:test";
import { sealedFiles } from "../scripts/rebuild/lib/candidate-builds";

const D = (n: number) => n.toString(16).padStart(64, "0");
const b64 = (hex: string) => Buffer.from(hex, "hex").toString("base64");

/** A `files2` entry for a file sealed by SHA-256, under its key as written. */
const file = (key: string, digest: string) =>
	`\t\t<key>${key}</key>\n\t\t<dict>\n\t\t\t<key>hash2</key>\n\t\t\t<data>\n\t\t\t${b64(digest)}\n\t\t\t</data>\n\t\t</dict>\n`;

/** A `files2` entry for a sealed link, under its key and target as written. */
const link = (key: string, target: string) =>
	`\t\t<key>${key}</key>\n\t\t<dict>\n\t\t\t<key>symlink</key>\n\t\t\t<string>${target}</string>\n\t\t</dict>\n`;

/** The lines of a signature record whose `files2` list holds these entries. */
const record = (...entries: string[]): string[] =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>files2</key>\n\t<dict>\n${entries.join("")}\t</dict>\n</dict>\n</plist>`.split(
		"\n",
	);

describe("a sealed name is the file's real name", () => {
	test("the two theme names with an ampersand", () => {
		const sealed = sealedFiles(
			record(
				file("Resources/yen/themes/Moss &amp; Ember", D(1)),
				file("Resources/yen/themes/Ribbon &amp; Return", D(2)),
			),
		);
		expect(sealed && [...sealed]).toEqual([
			[
				"Resources/yen/themes/Moss & Ember",
				{ sha256: D(1), target: undefined },
			],
			[
				"Resources/yen/themes/Ribbon & Return",
				{ sha256: D(2), target: undefined },
			],
		]);
	});

	test("each named entity and each numeric reference", () => {
		const sealed = sealedFiles(
			record(
				file("Resources/a &lt;b&gt; &quot;c&quot; &apos;d&apos;", D(3)),
				file("Resources/e &#38; f &#x26; g &#233;", D(4)),
			),
		);
		expect(sealed && [...sealed.keys()]).toEqual([
			`Resources/a <b> "c" 'd'`,
			"Resources/e & f & g \u00e9",
		]);
	});

	test("a link's target", () => {
		const sealed = sealedFiles(
			record(link("Frameworks/x &amp; y", "Versions/&lt;A&gt;")),
		);
		expect(sealed?.get("Frameworks/x & y")).toEqual({
			sha256: undefined,
			target: "Versions/<A>",
		});
	});

	test("a name written without references is unchanged", () => {
		const sealed = sealedFiles(record(file("Resources/About.nib", D(5))));
		expect(sealed && [...sealed.keys()]).toEqual(["Resources/About.nib"]);
	});
});

describe("a reference it does not know makes the list unreadable", () => {
	const unknown = [
		"Resources/a &nbsp; b",
		"Resources/a &constructor; b",
		"Resources/a & b",
		"Resources/a &amp b",
		"Resources/a &#; b",
		"Resources/a &#0; b",
		"Resources/a &#xD800; b",
		"Resources/a &#x110000; b",
		"Resources/a &#8; b",
		"Resources/a &#X26; b",
	];

	for (const key of unknown)
		test(`in a name: ${key}`, () => {
			expect(sealedFiles(record(file(key, D(6))))).toBeNull();
		});

	test("in a link's target", () => {
		expect(
			sealedFiles(record(link("Frameworks/x", "Versions/&nbsp;"))),
		).toBeNull();
	});
});
