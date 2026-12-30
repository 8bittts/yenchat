// YEN's text is English, so macOS must not find another language in the app or
// in a bundle inside it: a folder or a list of languages there puts the user's
// language into Sparkle's windows and into AppKit's own words. The last phase of
// the bundle driver leaves Sparkle's English alone, and gate 05 judges the app
// (tests/443 proves that it runs the check).

import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	cpSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(60_000);
const REPO = join(import.meta.dir, "..");
const LIB = join(REPO, "scripts/lib/bundle-english.sh");
const PHASE = join(
	REPO,
	"scripts/lib/bundle-resource-phases/06-sparkle-english.sh",
);
const FRAMEWORK = "Contents/Frameworks/Sparkle.framework";
const B = `${FRAMEWORK}/Versions/B`;
const UPDATER = `${B}/Updater.app`;
/** Each nested bundle: its folder, its executable and its identifier. */
const NESTED = [
	[`${B}/XPCServices/Downloader.xpc`, "Contents", "Downloader"],
	[`${B}/XPCServices/Installer.xpc`, "Contents", "Installer"],
	[UPDATER, "Contents", "Updater"],
	[B, "Resources", "Sparkle"],
] as const;
const PLISTS = [
	"Contents/Info.plist",
	...NESTED.map(([bundle, folder]) => `${bundle}/${folder}/Info.plist`),
];
const EN = "<key>CFBundleDevelopmentRegion</key><string>en</string>";
const languages = (...codes: string[]) =>
	`<key>CFBundleLocalizations</key><array>${codes.map((c) => `<string>${c}</string>`).join("")}</array>`;

const scratch = mkdtempSync(join(tmpdir(), "yen-bundle-english-"));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
let made = 0;

function put(app: string, path: string, text: string): void {
	mkdirSync(dirname(join(app, path)), { recursive: true });
	writeFileSync(join(app, path), text);
}
const plist = (keys: string) =>
	`<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict>${keys}</dict></plist>\n`;

/** An app in English alone, with the four bundles that Sparkle brings. */
function englishApp(): string {
	made += 1;
	const app = join(scratch, String(made), "YEN.app");
	for (const path of PLISTS) put(app, path, plist(EN));
	put(app, `${B}/Resources/Base.lproj/Sparkle.strings`, "x\n");
	put(app, "Contents/Resources/en.lproj/Main.strings", "x\n");
	return app;
}

function run(program: string, app: string) {
	const r = spawnSync("/bin/bash", ["-c", program, "_", app], {
		encoding: "utf8",
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}`.trim() };
}
const check = (app: string) =>
	run(`source "${LIB}" && verify_bundle_english "$1"`, app);

describe("verify_bundle_english", () => {
	test("passes English alone, with the count of the bundles it read", () => {
		const app = englishApp();
		const verified = {
			status: 0,
			out: "Verified English alone: 5 bundles.",
		};
		expect(check(app)).toEqual(verified);
		for (const path of PLISTS) put(app, path, plist(EN + languages("en")));
		expect(check(app)).toEqual(verified);
	});

	test("names a language folder other than Base and en, in the app and in each nested bundle", () => {
		for (const path of [
			"Contents/Resources/de.lproj",
			`${B}/Resources/de.lproj`,
			`${UPDATER}/Contents/Resources/pt-BR.lproj`,
			`${B}/XPCServices/Installer.xpc/Contents/Resources/zh_CN.lproj`,
			"Contents/Resources/DE.LPROJ",
		]) {
			const app = englishApp();
			put(app, `${path}/Main.strings`, "x\n");
			expect(check(app)).toEqual({
				status: 1,
				out: `ERROR: not in English alone: ${path}`,
			});
		}
	});

	test("names each property list with another language, and one that it cannot read", () => {
		for (const path of PLISTS)
			for (const [text, key] of [
				[plist(""), "CFBundleDevelopmentRegion"],
				[plist(EN.replace("en<", "de<")), "CFBundleDevelopmentRegion"],
				["", "CFBundleDevelopmentRegion"],
				[plist(EN + languages("en", "de")), "CFBundleLocalizations"],
				[plist(EN + languages("de")), "CFBundleLocalizations"],
				[plist(EN + languages()), "CFBundleLocalizations"],
				[
					plist(`${EN}<key>CFBundleAllowMixedLocalizations</key><true/>`),
					"CFBundleAllowMixedLocalizations",
				],
			] as const) {
				const app = englishApp();
				put(app, path, text);
				expect(check(app), `${path} ${text}`).toEqual({
					status: 1,
					out: `ERROR: not in English alone: ${path} (${key})`,
				});
			}
	});

	test("fails when it reads fewer nested bundles than Sparkle has, and without the app's own list", () => {
		for (const path of PLISTS.slice(1)) {
			const app = englishApp();
			rmSync(join(app, path));
			expect(check(app)).toEqual({
				status: 1,
				out: "ERROR: the language check read 3 nested bundles, expected at least 4",
			});
		}
		const app = englishApp();
		rmSync(join(app, "Contents/Info.plist"));
		expect(check(app).status).toBe(1);
		expect(check(join(scratch, "absent.app")).status).toBe(1);
	});
});

describe("the bundle phase for Sparkle", () => {
	const tool = (name: string, args: string[]) => {
		const r = spawnSync(name, args, { encoding: "utf8" });
		expect(r.status, `${args.join(" ")}\n${r.stdout}${r.stderr}`).toBe(0);
		return `${r.stdout}${r.stderr}`;
	};
	const codesign = (...args: string[]) => tool("/usr/bin/codesign", args);
	const signature = (path: string) =>
		codesign("-dvv", path)
			.split("\n")
			.filter((l) => /^(Identifier|Signature|Runtime Version)=/.test(l))
			.concat(/flags=\S+/.exec(codesign("-dv", path)) ?? []);
	const phase = (app: string) =>
		run(`set -e; APP_PATH="$1"; source "${PHASE}"; echo phase-complete`, app);

	/** Sparkle as its package holds it: signed ad hoc, in German and Japanese too. */
	function packaged(): string {
		const app = englishApp();
		put(
			app,
			`${UPDATER}/Contents/Info.plist`,
			plist(EN + languages("en", "de")),
		);
		for (const code of ["de", "ja"])
			put(app, `${B}/Resources/${code}.lproj/Sparkle.strings`, "x\n");
		symlinkSync("B", join(app, `${FRAMEWORK}/Versions/Current`));
		for (const name of ["Resources", "Sparkle", "Updater.app", "XPCServices"])
			symlinkSync(`Versions/Current/${name}`, join(app, FRAMEWORK, name));
		for (const [bundle, folder, name] of NESTED) {
			const file = join(
				app,
				bundle,
				...(folder === "Contents" ? ["Contents/MacOS"] : []),
				name,
			);
			mkdirSync(dirname(file), { recursive: true });
			copyFileSync("/usr/bin/true", file);
			const list = join(app, bundle, folder, "Info.plist");
			for (const [key, value] of [
				["CFBundleExecutable", name],
				["CFBundleIdentifier", `org.example.${name}`],
			] as const)
				tool("/usr/bin/plutil", ["-insert", key, "-string", value, list]);
			codesign("-fs", "-", "--options", "runtime", join(app, bundle));
		}
		codesign("--verify", "--deep", "--strict", join(app, FRAMEWORK));
		return app;
	}

	test("leaves English alone under a valid signature of the same kind, also on its second run", () => {
		const app = packaged();
		const updater = join(app, UPDATER);
		const framework = join(app, FRAMEWORK);
		const before = [updater, framework].map(signature);
		expect(before.flat()).toContain("Signature=adhoc");
		expect(before.flat().join(" ")).toContain("runtime");
		expect(check(app).status).toBe(1);
		for (const _ of ["first", "second"]) {
			const r = phase(app);
			expect(r.out).toContain("phase-complete");
			expect(check(app).out).toBe("Verified English alone: 5 bundles.");
			codesign("--verify", "--deep", "--strict", framework);
			expect([updater, framework].map(signature)).toEqual(before);
		}
		expect(readdirSync(join(app, B, "Resources")).sort()).toEqual([
			"Base.lproj",
			"Info.plist",
		]);
	});

	test("stops the build without Sparkle, and when a nested signature is not valid", () => {
		const app = packaged();
		const broken = join(scratch, "broken/YEN.app");
		cpSync(app, broken, { recursive: true, verbatimSymlinks: true });
		put(
			broken,
			`${B}/XPCServices/Installer.xpc/Contents/Info.plist`,
			plist(EN),
		);
		rmSync(join(app, FRAMEWORK), { recursive: true });
		for (const path of [app, broken]) {
			const r = phase(path);
			expect(r.status, r.out).not.toBe(0);
			expect(r.out).not.toContain("phase-complete");
		}
	});
});
