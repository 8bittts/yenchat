import { afterAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const root = join(import.meta.dir, "..");
const MODEL = "rebuild/tracked/project-model.json";
const HOST_PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function put(dir: string, rel: string, text: string): void {
	mkdirSync(dirname(join(dir, rel)), { recursive: true });
	writeFileSync(join(dir, rel), text);
}

/** A tree with the sync script, its libraries, both projects and the host model, at 1.313. */
function tree(version: string, omit: string[] = []): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-386-"));
	dirs.push(dir);
	for (const rel of [
		"scripts/02-sync-versions.sh",
		"scripts/lib/gate-receipt.sh",
		"scripts/lib/version-utils.sh",
		"scripts/lib/python-utils.sh",
		"scripts/lib/json-utils.py",
		"scripts/lib/units/02-sync-versions.units",
	])
		cpSync(join(root, rel), join(dir, rel));
	const files: Record<string, string> = {
		"public/stable/version.json": `{\n  "version": "${version}",\n  "url": "https://example.invalid/yen-1313.dmg",\n  "sha256": "x"\n}\n`,
		"package.json": '{\n  "name": "x",\n  "version": "1.313"\n}\n',
		"yen-terminal/ghostty/macos/YEN.xcodeproj/project.pbxproj":
			"MARKETING_VERSION = 1.313;\nCURRENT_PROJECT_VERSION = 1313;\n",
		"yen-terminal/ghostty/macos/YEN-Info.plist":
			"<plist><dict><key>CFBundleShortVersionString</key><string>1.313</string><key>CFBundleVersion</key><string>1313</string></dict></plist>\n",
		[HOST_PROJECT]:
			"\t\t\t\tCURRENT_PROJECT_VERSION = 1313;\n\t\t\t\tMARKETING_VERSION = 1.313;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1313;\n\t\t\t\tMARKETING_VERSION = 1.313;\n\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 27.0;\n",
		[MODEL]:
			'{\n\t"settings": {\n\t\t"YEN": {\n\t\t\t"Debug": {\n\t\t\t\t"CURRENT_PROJECT_VERSION": "1313",\n\t\t\t\t"MACOSX_DEPLOYMENT_TARGET": "27.0",\n\t\t\t\t"MARKETING_VERSION": "1.313"\n\t\t\t},\n\t\t\t"Release": {\n\t\t\t\t"CURRENT_PROJECT_VERSION": "1313",\n\t\t\t\t"MARKETING_VERSION": "1.313"\n\t\t\t}\n\t\t}\n\t}\n}\n',
	};
	for (const [rel, text] of Object.entries(files))
		if (!omit.includes(rel)) put(dir, rel, text);
	return dir;
}

function sync(dir: string, optOut = false) {
	const { YEN_ALLOW_MISSING_VENDOR_TREE: _opt, ...env } = process.env;
	if (optOut) env.YEN_ALLOW_MISSING_VENDOR_TREE = "1";
	const r = spawnSync("/bin/bash", ["scripts/02-sync-versions.sh"], {
		cwd: dir,
		env,
		encoding: "utf8",
		timeout: 60_000,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");

describe("02-sync-versions writes the tracked host's version from version.json", () => {
	test("a 2.000 version.json sets every host version field to 2.000 and 2000", () => {
		const dir = tree("2.000");
		const r = sync(dir);
		expect(r.status, r.out).toBe(0);
		const project = read(dir, HOST_PROJECT);
		expect(project.match(/MARKETING_VERSION = 2\.000;/g)?.length).toBe(2);
		expect(project.match(/CURRENT_PROJECT_VERSION = 2000;/g)?.length).toBe(2);
		expect(project).toContain("MACOSX_DEPLOYMENT_TARGET = 27.0;");
		const model = JSON.parse(read(dir, MODEL));
		expect(model.settings.YEN.Debug).toEqual({
			CURRENT_PROJECT_VERSION: "2000",
			MACOSX_DEPLOYMENT_TARGET: "27.0",
			MARKETING_VERSION: "2.000",
		});
		expect(model.settings.YEN.Release).toEqual({
			CURRENT_PROJECT_VERSION: "2000",
			MARKETING_VERSION: "2.000",
		});
		expect(read(dir, MODEL)).toContain('\t\t\t\t"MARKETING_VERSION": "2.000"');
		expect(r.out).toContain("RAN|file-sync|");
	});

	test("the sync leaves the version.json release fields alone", () => {
		const dir = tree("2.000");
		const before = read(dir, "public/stable/version.json");
		expect(sync(dir).status).toBe(0);
		expect(read(dir, "public/stable/version.json")).toBe(before);
	});

	for (const missing of [MODEL, HOST_PROJECT])
		test(`a missing ${missing} fails, with or without the generated-tree opt-out`, () => {
			for (const optOut of [false, true]) {
				const r = sync(tree("2.000", [missing]), optOut);
				expect(r.status, r.out).not.toBe(0);
				expect(r.out).toContain(`${missing} is missing`);
			}
		});
});

describe("the committed tree has one version", () => {
	const version = JSON.parse(read(root, "public/stable/version.json"))
		.version as string;
	const build = String(Number(version.replace(".", "")));

	test("every host version field equals version.json", () => {
		const project = read(root, HOST_PROJECT);
		const marketing = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)];
		const builds = [...project.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)];
		expect(marketing.length).toBeGreaterThan(0);
		expect(builds.length).toBeGreaterThan(0);
		expect(new Set(marketing.map((m) => m[1]))).toEqual(new Set([version]));
		expect(new Set(builds.map((m) => m[1]))).toEqual(new Set([build]));
		const model = read(root, MODEL);
		const modelVersions = [
			...model.matchAll(/"MARKETING_VERSION": "([^"]+)"/g),
		].map((m) => m[1]);
		const modelBuilds = [
			...model.matchAll(/"CURRENT_PROJECT_VERSION": "([^"]+)"/g),
		].map((m) => m[1]);
		expect(modelVersions.length).toBe(marketing.length);
		expect(new Set(modelVersions)).toEqual(new Set([version]));
		expect(new Set(modelBuilds)).toEqual(new Set([build]));
		expect(JSON.parse(read(root, "package.json")).version).toBe(version);
	});
});
