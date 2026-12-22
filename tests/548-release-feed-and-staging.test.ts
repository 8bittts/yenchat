// The last steps of a release: the feed, its deltas, and the staged commit.
// They run after the image is public, so an optional part must not stop them,
// and the commit must carry every file the version sync wrote.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import {
	chmodSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const VERSION_FILES = [
	"package.json",
	"rebuild/tracked/project-model.json",
	"yen-app/YEN.xcodeproj/project.pbxproj",
];

const temps: string[] = [];
afterAll(() => {
	for (const dir of temps) rmSync(dir, { recursive: true, force: true });
});
let root = "";
const at = (path: string) => join(root, path);
function put(path: string, text: string, mode = 0o644) {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text);
	chmodSync(at(path), mode);
}
function copy(...paths: string[]) {
	for (const path of paths) {
		mkdirSync(dirname(at(path)), { recursive: true });
		cpSync(join(repoRoot, path), at(path), { recursive: true });
	}
}
let locale = "";
function run(script: string, ...args: string[]) {
	const r = spawnSync("/bin/bash", [at(script), ...args], {
		cwd: root,
		encoding: "utf8",
		env: {
			...process.env,
			HOME: at("home"),
			TMPDIR: `${root}/tmp`,
			PATH: `${at("bin")}:${process.env.PATH}`,
			...(locale && { LC_ALL: locale }),
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
const versionJson = (version: string, date = "", sha256 = "") =>
	put(
		"public/stable/version.json",
		`${JSON.stringify({ version, notes: "Short line", minOS: "27.0", releaseDate: date, sha256 }, null, 2)}\n`,
	);

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "yen-release-feed-"));
	temps.push(root);
	mkdirSync(at("tmp"));
	mkdirSync(at("home"));
	locale = "";
});

describe("the feed", () => {
	const DELTA = "YEN9001-9000.delta";

	/** A generator run on a stand-in image; `length` is what the tool claims for its delta. */
	function generate(length: number, date = "") {
		copy(
			"scripts/lib",
			"lib/release-notes",
			"yen-cli/lib",
			"yen-terminal/customizations/generate-appcast.sh",
		);
		put("scripts/lib/verify-macos-floor.sh", "exit 0\n");
		put("public/stable/yen-9001.dmg", "image\n");
		versionJson(
			"9.001",
			date,
			new Bun.CryptoHasher("sha256").update("image\n").digest("hex"),
		);
		// The image is judged by Apple's tools; tests/550 fails each of them.
		for (const name of ["codesign", "xcrun", "spctl"])
			put(`bin/${name}`, "#!/bin/bash\nexit 0\n", 0o755);
		put(
			"volume/YEN/YEN.app/Contents/Info.plist",
			'<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleShortVersionString</key><string>9.001</string><key>CFBundleVersion</key><string>9001</string></dict></plist>\n',
		);
		// The mounted image is a folder of this fixture.
		const generator = "yen-terminal/customizations/generate-appcast.sh";
		const text = readFileSync(at(generator), "utf8");
		put(generator, text.replaceAll("/Volumes/YEN", at("volume/YEN")), 0o755);
		put(
			"bin/hdiutil",
			`#!/bin/bash\n[ "$1" = attach ] && printf '/dev/disk9s1\\tApple_HFS\\t%s\\n' '${at("volume/YEN")}'\nexit 0\n`,
			0o755,
		);
		put(
			"bin/gh",
			'#!/bin/bash\nif [ "$2" = list ]; then echo v9.000; exit 0; fi\nwhile [ $# -gt 0 ]; do [ "$1" = --dir ] && echo old > "$2/yen-9000.dmg"; shift; done\n',
			0o755,
		);
		put("tools/sparkle/bin/generate_keys", "#!/bin/bash\necho key\n", 0o755);
		put(
			"tools/sparkle/bin/sign_update",
			'#!/bin/bash\necho \'sparkle:edSignature="c2ln" length="6"\'\n',
			0o755,
		);
		put(
			"tools/sparkle/bin/generate_appcast",
			`#!/bin/bash
while [ $# -gt 1 ]; do [ "$1" = -o ] && out="$2"; shift; done
printf 'delta' > "$1/${DELTA}"
cat > "$out" <<'XML'
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle"><channel><item><sparkle:version>9001</sparkle:version><sparkle:deltas><enclosure url="https://example.test/${DELTA}" sparkle:deltaFrom="9000" length="${length}" sparkle:edSignature="ZGVsdGE=" /></sparkle:deltas></item></channel></rss>
XML
`,
			0o755,
		);
		const r = run(generator);
		return {
			...r,
			feed:
				r.status === 0
					? readFileSync(at("public/stable/appcast.xml"), "utf8")
					: "",
			deltas: readdirSync(at("public/stable")).filter((f) =>
				f.endsWith(".delta"),
			),
		};
	}

	test("carries a delta that the tool made", () => {
		const r = generate("delta".length);
		expect(r.status, r.out).toBe(0);
		expect(r.feed).toContain('sparkle:deltaFrom="9000"');
		expect(r.deltas).toEqual([DELTA]);
	});

	test("ships the whole image alone when the delta record is wrong", () => {
		const r = generate(999);
		expect(r.status, r.out).toBe(0);
		expect(r.out).toContain("WARNING: delta selection failed");
		expect(r.out).toContain("Duplicate patch or incorrect size");
		expect(r.feed).toContain("yen-9001.dmg");
		expect(r.feed).not.toContain("sparkle:deltas");
		expect(r.deltas).toEqual([]);
	});

	test.each(["", "2026-12-21", "21 December"])(
		"has a publication date when version.json holds %p",
		(date) => {
			expect(generate("delta".length, date).feed).toMatch(
				/<pubDate>\w{3}, \d{2} \w{3} \d{4} \d{2}:\d{2}:\d{2} [+-]\d{4}<\/pubDate>/,
			);
		},
	);

	test.each(["", "2026-12-21"])(
		"names the day and the month in English when version.json holds %p",
		(date) => {
			locale = "de_DE.UTF-8";
			expect(generate("delta".length, date).feed).toMatch(
				/<pubDate>(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} /,
			);
		},
	);

	test("ships the whole image alone when there is no room for the delta copies", () => {
		put(
			"bin/cp",
			'#!/bin/bash\ncase "$*" in */archives/*) echo "No space left" >&2; exit 1 ;; esac\nexec /bin/cp "$@"\n',
			0o755,
		);
		const r = generate("delta".length);
		expect(r.status, r.out).toBe(0);
		expect(r.feed).toContain("yen-9001.dmg");
		expect(r.feed).not.toContain("sparkle:deltas");
		expect(readdirSync(at("tmp"))).toEqual([]);
	});
});

describe("the release commit", () => {
	const VERIFY = ".agents/skills/update-yen/scripts/verify-agent-work.sh";
	const git = (...args: string[]) => {
		const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
		expect(r.status, r.stderr).toBe(0);
		return r.stdout.trim().split("\n");
	};
	const key = generateKeyPairSync("ed25519");
	const signVersion = () =>
		put(
			"public/stable/version.sig",
			`${sign(null, readFileSync(at("public/stable/version.json")), key.privateKey).toString("base64")}\n`,
		);
	const releaseFiles = () => {
		const update = key.publicKey
			.export({ type: "spki", format: "der" })
			.subarray(-32)
			.toString("base64");
		put(
			"yen-app/inherited/macos/YEN-Info.plist",
			`<?xml version="1.0"?><plist version="1.0"><dict><key>SUPublicEDKey</key><string>${update}</string></dict></plist>\n`,
		);
		put("public/stable/yen-9001.dmg", "image\n");
		put("public/stable/YEN9001-9000.delta", "delta");
		signVersion();
		put("public/stable/yen-9001.dmg.sha256", "x\n");
		put(
			"public/stable/appcast.xml",
			'<enclosure\n  url="https://example.test/yen-9001.dmg"\n  length="6" />\n<enclosure url="https://example.test/YEN9001-9000.delta" length="5" />\n',
		);
		published("x");
		const lines = readdirSync(at("public/stable"))
			.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
			.map((name) => {
				const bytes = readFileSync(at(`public/stable/${name}`));
				return `${createHash("sha256").update(bytes).digest("hex")}  ./${name}\n`;
			});
		put("tmp/released-files.sha256", lines.join(""));
	};
	/** GitHub serves this text as the checksum of the image. */
	const published = (text: string) =>
		put(
			"bin/curl",
			`#!/bin/bash\ncase "$*" in *releases/download/v9.001/yen-9001.dmg.sha256) echo '${text}' ;; *) exit 22 ;; esac\n`,
			0o755,
		);

	beforeEach(() => {
		copy(
			"scripts/lib",
			"scripts/02-sync-versions.sh",
			"scripts/07-stage-release.sh",
			VERIFY,
			...VERSION_FILES,
		);
		git("init", "-q");
		git("add", ...VERSION_FILES);
		git("commit", "-qm", "before");
		versionJson("9.001");
		expect(run("scripts/02-sync-versions.sh").status).toBe(0);
	});

	test("holds every file the version sync wrote", () => {
		const written = git("diff", "--name-only");
		expect(written.sort()).toEqual([...VERSION_FILES].sort());
		releaseFiles();
		const r = run("scripts/07-stage-release.sh");
		expect(r.status, r.out).toBe(0);
		const staged = git("diff", "--cached", "--name-only");
		for (const path of written) expect(staged).toContain(path);
		expect(run(VERIFY, "verify").status).toBe(0);
	});

	test("is not staged while GitHub does not serve its image", () => {
		releaseFiles();
		published("another");
		const r = run("scripts/07-stage-release.sh");
		expect(r.out).toContain("v9.001 is not published");
		expect(r.out).not.toContain("push origin main");
		expect(r.status).toBe(1);
		expect(git("diff", "--cached", "--name-only")).toEqual([""]);
	});

	test("is not staged without its checksum, and keeps the index as it was", () => {
		put("public/stable/yen-9000.dmg.sha256", "old\n");
		git("add", "public/stable/yen-9000.dmg.sha256");
		git("commit", "-qm", "the live release");
		releaseFiles();
		rmSync(at("public/stable/yen-9001.dmg.sha256"));
		expect(run("scripts/07-stage-release.sh").status).toBe(1);
		expect(git("diff", "--cached", "--name-only")).toEqual([""]);
	});

	test("is not staged with a file that changed after the release", () => {
		const refused = (what: string) => {
			const r = run("scripts/07-stage-release.sh");
			expect(r.out, what).toContain("are not the ones that were judged");
			expect(r.status, what).toBe(1);
			expect(git("diff", "--cached", "--name-only")).toEqual([""]);
		};
		const wrong: [string, string, string][] = [
			["version.json", "Short line", "Other line"],
			["appcast.xml", 'length="6"', 'length="7"'],
			["appcast.xml", "example.test", "other.test"],
			["yen-9001.dmg", "image", "IMAGE"],
			["YEN9001-9000.delta", "delta", "DELTA"],
		];
		for (const [name, from, to] of wrong) {
			releaseFiles();
			const path = `public/stable/${name}`;
			const text = readFileSync(at(path), "utf8");
			put(path, text.replaceAll(from, to));
			refused(name);
			put(path, text);
		}
		rmSync(at("tmp/released-files.sha256"));
		refused("no record of the release");
	});

	test.each([
		"public/stable/version.json",
		"public/stable/version.sig",
		"public/stable/appcast.xml",
		"public/stable/yen-9001.dmg.sha256",
		...VERSION_FILES,
	])("is not staged when %s is a link to the same bytes", (path) => {
		releaseFiles();
		renameSync(at(path), at("the-same-bytes"));
		symlinkSync(at("the-same-bytes"), at(path));
		const r = run("scripts/07-stage-release.sh");
		expect(r.out).toContain(`${path} is not a regular file`);
		expect(r.status).toBe(1);
		expect(git("diff", "--cached", "--name-only")).toEqual([""]);
	});

	const OLD_SUM = "public/stable/yen-8000.dmg.sha256";
	test.each([
		[["notes/draft.md"], () => put("notes/draft.md", "mine\n")],
		[["README.md"], () => put("README.md", "changed\n")],
		[["README.md"], () => rmSync(at("README.md"))],
		[
			["README.md", "notes/draft.md"],
			() => {
				mkdirSync(at("notes"));
				renameSync(at("README.md"), at("notes/draft.md"));
			},
		],
		[[OLD_SUM], () => put(OLD_SUM, "old\n")],
	])("is not staged beside %j that another task staged", (paths, change) => {
		put("README.md", "a file of the project\n");
		git("add", "README.md");
		git("commit", "-qm", "readme");
		releaseFiles();
		change();
		git("add", "-A", "--", ...paths);
		const index = () =>
			git("diff", "--cached", "--no-renames", "--name-status");
		const before = index();
		expect(before.length).toBe(paths.length);
		const r = run("scripts/07-stage-release.sh");
		for (const path of paths) expect(r.out).toContain(`    ${path}\n`);
		expect(r.out).not.toContain("push origin main");
		expect(r.status).toBe(1);
		expect(index()).toEqual(before);
	});

	test("is staged again over its own files, and drops the old checksum", () => {
		put("public/stable/yen-9000.dmg.sha256", "old\n");
		git("add", "public/stable/yen-9000.dmg.sha256");
		git("commit", "-qm", "the live release");
		// The finalizer replaces the whole folder.
		rmSync(at("public/stable/yen-9000.dmg.sha256"));
		releaseFiles();
		expect(run("scripts/07-stage-release.sh").status).toBe(0);
		const r = run("scripts/07-stage-release.sh");
		expect(r.status, r.out).toBe(0);
		expect(
			git("diff", "--cached", "--no-renames", "--name-status").sort(),
		).toEqual(
			[
				"A\tpublic/stable/appcast.xml",
				"A\tpublic/stable/version.sig",
				"A\tpublic/stable/yen-9001.dmg.sha256",
				"D\tpublic/stable/yen-9000.dmg.sha256",
				"A\tpublic/stable/version.json",
				...VERSION_FILES.map((path) => `M\t${path}`),
			].sort(),
		);
	});

	test("needs no version file that an earlier commit holds", () => {
		git("commit", "-qam", "version");
		releaseFiles();
		expect(run("scripts/07-stage-release.sh").status).toBe(0);
		const r = run(VERIFY, "verify");
		expect(r.status, r.out).toBe(0);
	});

	test.each(VERSION_FILES)("is refused without the new %s", (path) => {
		releaseFiles();
		expect(run("scripts/07-stage-release.sh").status).toBe(0);
		git("reset", "-q", "--", path);
		const r = run(VERIFY, "verify");
		expect(r.out).toContain(`[FAIL] not staged: ${path}`);
		expect(r.status).toBe(1);
	});
});
