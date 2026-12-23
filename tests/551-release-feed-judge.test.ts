// A wrong feed costs every installed copy its update, so the feed is judged as
// an installed YEN judges it, before the upload and again by gate 05, which can
// also read the folder of a run that uploaded nothing.

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	APP,
	at,
	commit,
	DELTA,
	environment,
	finalize,
	makeRelease,
	OUT,
	removeReleases,
	repoRoot,
} from "./fixtures/finalizer-release";

setDefaultTimeout(180_000);
afterAll(removeReleases);
beforeAll(() => {
	makeRelease();
	const r = finalize("--no-upload", at(OUT));
	expect(r.status, r.out).toBe(0);
});

const DATE = /"releaseDate": "[^"]*"/;
const FEED = `${OUT}/appcast.xml`;
/** Another text than `c`: a digest or a signature may start with any character. */
const otherThan = (c: string) => (c === "0" ? "1" : "0");
function changed<T>(
	path: string,
	change: (text: string) => string,
	act: () => T,
): T {
	const before = readFileSync(at(path), "utf8");
	const after = change(before);
	expect(after).not.toBe(before);
	writeFileSync(at(path), after);
	try {
		return act();
	} finally {
		writeFileSync(at(path), before);
	}
}
function run(command: string[]) {
	const r = spawnSync(command[0] as string, command.slice(1), {
		encoding: "utf8",
		env: environment(),
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const judge = () =>
	run([
		process.execPath,
		at("scripts/release/check-feed.ts"),
		at(OUT),
		at(APP),
	]);

const WRONG: [string, (feed: string) => string, string][] = [
	[
		"another length",
		(f) => f.replace(/length="\d+"/, 'length="1"'),
		"is not 1 bytes",
	],
	[
		"another build",
		(f) => f.replace(">9001<", ">9000<"),
		"the item is not 9.001",
	],
	[
		"another host",
		(f) => f.replace("https://github.com/", "https://example.test/"),
		"wrong URL",
	],
	[
		"another minimum system",
		(f) => f.replace(">27.0<", ">99.0<"),
		"the minimum system is not 27.0",
	],
	[
		"a delta that is not there",
		(f) => f.replaceAll(DELTA, "YEN9001-8999.delta"),
		"the folder has no YEN9001-8999.delta",
	],
	[
		"a channel",
		(f) =>
			f.replace("</item>", "<sparkle:channel>beta</sparkle:channel></item>"),
		"unexpected sparkle:channel",
	],
	[
		"a maximum system",
		(f) =>
			f.replace(
				"</item>",
				"<sparkle:maximumSystemVersion>26.0</sparkle:maximumSystemVersion></item>",
			),
		"unexpected sparkle:maximumSystemVersion",
	],
	[
		"an image for another system",
		(f) => f.replace("<enclosure", '<enclosure sparkle:os="windows"'),
		"unexpected sparkle:os",
	],
	[
		"a second image in another form",
		(f) =>
			f.replace(
				"</item>",
				'<enclosure url="https://example.test/x.dmg"></enclosure></item>',
			),
		"an enclosure that the judge did not read",
	],
	[
		"a second item with an attribute",
		(f) => f.replace("</item>", '</item><item x="1"></item>'),
		"not exactly one item",
	],
	[
		"an item in a comment",
		(f) => f.replace("<item>", "<!-- <item>").replace("</item>", "</item> -->"),
		"a comment",
	],
	[
		"a delta from another build",
		(f) => f.replace(/deltaFrom="\d+"/, 'deltaFrom="8888"'),
		"is not from build 8888",
	],
	[
		"the image in a processing instruction",
		(f) => f.replace(/<enclosure[^>]*?\/>/, (e) => `<?x ${e} ?>`),
		"in its place",
	],
	[
		"the image outside the item",
		(f) => {
			const image = /<enclosure[^>]*?\/>/.exec(f)?.[0] ?? "";
			return f.replace(image, "").replace("<item>", `${image}<item>`);
		},
		"in its place",
	],
	[
		"the image inside the deltas",
		(f) => {
			const image = /<enclosure[^>]*?\/>/.exec(f)?.[0] ?? "";
			return f
				.replace(image, "")
				.replace("</sparkle:deltas>", `${image}</sparkle:deltas>`);
		},
		"in its place",
	],
	[
		"a delta outside the deltas",
		(f) => f.replace(/<sparkle:deltas[^>]*>|<\/sparkle:deltas>/g, ""),
		"in its place",
	],
	[
		"a delta twice",
		(f) =>
			f.replace(
				/(<sparkle:deltas[^>]*>)(<enclosure[^>]*?\/>)/,
				(_, open, e) => `${open}${e}${e}`,
			),
		"more than once",
	],
	[
		"the version outside the item",
		(f) => {
			const v = "<sparkle:version>9001</sparkle:version>";
			return f.replace(v, "").replace("<item>", `${v}<item>`);
		},
		"in its place",
	],
	[
		"the minimum system in the title",
		(f) => {
			const v = /<sparkle:minimumSystemVersion>.*?<\/[^>]*>/.exec(f)?.[0] ?? "";
			return f.replace(v, "").replace("</title>", `${v}</title>`);
		},
		"in its place",
	],
	[
		"the item outside the channel",
		(f) =>
			f
				.replace("<item>", "</channel><item>")
				.replace("</item>", "</item><channel>")
				.replace(/<channel>\s*<\/channel>/, ""),
		"in its place",
	],
	[
		"another address for the namespace",
		(f) => f.replaceAll("xml-namespaces/sparkle", "xml-namespaces/other"),
		"in its place",
	],
	["a cut end", (f) => f.slice(0, f.indexOf("</channel>")), "is no whole XML"],
	[
		"a second item",
		(f) => f.replace("</item>", "</item><item></item>"),
		"not exactly one item",
	],
];

describe("the judge of a feed", () => {
	test("passes the feed the release made and counts its files", () => {
		const r = judge();
		expect(r.out).toBe("RAN|release-feed|build=9001 files=2\n");
		expect(r.status).toBe(0);
	});

	test.each(WRONG)("refuses %s", (_, change, reason) => {
		const r = changed(FEED, change, judge);
		expect(r.out).toContain(reason);
		expect(r.status).toBe(1);
	});

	test("refuses another checksum, and version files that changed", () => {
		const cases = [
			["yen-9001.dmg.sha256", "yen-9001.dmg.sha256 is not the digest"],
			["version.json", "version.sig is not the signature of version.json"],
			["version.sig", "version.sig is not the signature of version.json"],
		] as const;
		for (const [name, reason] of cases) {
			const other = name === "version.json" ? "Short line" : /^./;
			const r = changed(
				`${OUT}/${name}`,
				(t) => t.replace(other, otherThan),
				judge,
			);
			expect(r.out, name).toContain(reason);
			expect(r.status).toBe(1);
		}
	});

	test.each([
		["minOS", '"minOS": "27.0"', '"minOS": "99.0"', "minimum system 99.0"],
		[
			"address",
			"github.com/8bittts",
			"example.test/8bittts",
			"another address",
		],
		["date", DATE, '"releaseDate": ""', "no release date"],
		["day", DATE, '"releaseDate": "2026-99-99"', "no release date"],
		["list", DATE, '"releaseDate": ["2026-12-21"]', "no release date"],
		["future", DATE, '"releaseDate": "2199-01-01"', "is not from"],
		["past", DATE, '"releaseDate": "2020-01-01"', "is not from"],
	] as const)(
		"refuses a signed version.json with another %s",
		(_, from, to, reason) => {
			const signature = readFileSync(at(`${OUT}/version.sig`), "utf8");
			const r = changed(
				`${OUT}/version.json`,
				(t) => t.replace(from, to),
				() => {
					const made = run([
						at("tools/sparkle/bin/sign_update"),
						at(`${OUT}/version.json`),
					]).out;
					writeFileSync(
						at(`${OUT}/version.sig`),
						/edSignature="([^"]*)"/.exec(made)?.[1] ?? "",
					);
					return judge();
				},
			);
			writeFileSync(at(`${OUT}/version.sig`), signature);
			expect(r.out).toContain(reason);
			expect(r.status).toBe(1);
		},
	);

	test.each([
		"notes.txt",
		".hidden",
		"YEN9001-8000.delta",
		"yen-8000.dmg",
		"more/",
		"version.sig",
	])("refuses %s beside the files of the release, or a link as one", (name) => {
		const path = at(`${OUT}/${name}`);
		const real = at("../version.sig");
		if (name === "version.sig") {
			renameSync(path, real);
			symlinkSync(real, path);
		} else if (name.endsWith("/")) mkdirSync(path);
		else writeFileSync(path, "x\n");
		const r = judge();
		rmSync(path, { recursive: true });
		if (name === "version.sig") renameSync(real, path);
		expect(r.out).toContain(
			`${name.replace("/", "")} is no file of this release`,
		);
		expect(r.status).toBe(1);
	});

	test("refuses a delta or an image with changed bytes", () => {
		for (const name of [DELTA, "yen-9001.dmg"]) {
			const r = changed(`${OUT}/${name}`, (t) => t.replace(/^./, "X"), judge);
			expect(r.out).toContain(`the signature of ${name} is not by the key`);
			expect(r.status).toBe(1);
		}
	});
});

describe("05-detect-failures.sh --release-dir", () => {
	beforeAll(() => {
		for (const path of ["scripts", "yen-app/inherited/macos", "yen-cli/lib"])
			cpSync(join(repoRoot, path), at(path), { recursive: true });
		writeFileSync(at("scripts/manual/14-verify-dmg-layout.sh"), "exit 0\n");
	});
	const detect = (...args: string[]) =>
		run([
			"/bin/bash",
			at("scripts/05-detect-failures.sh"),
			"--app",
			at(APP),
			"--commit",
			commit,
			...args,
		]).out;

	test("reads the release files of the folder and not of public/stable", () => {
		expect(detect()).toContain("DMG checksum not found");
		const out = detect("--release-dir", at(OUT));
		expect(out).toContain("RECEIPT gate=05-detect-failures");
		for (const issue of [
			"DMG checksum",
			"version.sig",
			"version.json",
			"DMG not found",
			"Appcast",
			"appcast",
		])
			expect(out).not.toContain(`X ${issue}`);
		expect(out).toMatch(/RAN\|consistency\|.*feed_files=2/);
	});

	test("fails on a wrong feed", () => {
		const [, change, reason] = WRONG[3] ?? ["", (f: string) => f, ""];
		const out = changed(FEED, change, () => detect("--release-dir", at(OUT)));
		expect(out).toContain(`Appcast: `);
		expect(out).toContain(reason);
	});

	test("needs a folder", () => {
		expect(detect("--release-dir")).toContain("--release-dir needs a folder");
		expect(detect("--release-dir", at("absent"))).toContain("no folder");
	});
});
