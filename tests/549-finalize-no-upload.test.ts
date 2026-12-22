// `finalize-build.sh --no-upload <folder>` makes the signed release files for a
// rehearsal. It must leave a whole release in that folder, reach neither
// `gh release create` nor `gh release upload`, and leave public/stable as it is.

import {
	afterAll,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	at,
	calls,
	commit,
	contents,
	DELTA,
	environment,
	finalize,
	IMAGE,
	makeRelease,
	PHASES,
	put,
	removeReleases,
	signed,
} from "./fixtures/finalizer-release";

setDefaultTimeout(60_000);
afterAll(removeReleases);
beforeEach(makeRelease);

describe("a run with --no-upload", () => {
	test("leaves a whole release in the folder and publishes nothing", () => {
		const before = contents("public/stable");
		const r = finalize("--no-upload", at("out"));
		expect(r.status, r.out).toBe(0);

		expect(calls()).not.toMatch(/release (create|upload|edit|delete)/);
		expect(calls()).not.toContain("curl");
		expect(contents("public/stable")).toEqual(before);
		expect(r.out).toMatch(
			/RAN\|finalize-build\|uploaded=no files=6 sha256=[0-9a-f]{64} folder=/,
		);
		expect(r.out).not.toContain("Release packaged");
		expect(r.out).not.toContain("refuses to publish");

		const out = contents("out");
		expect(Object.keys(out)).toEqual([
			DELTA,
			"appcast.xml",
			"version.json",
			"version.sig",
			"yen-9001.dmg",
			"yen-9001.dmg.sha256",
		]);
		const file = (name: string) => out[name] ?? "";
		const feed = file("appcast.xml");
		const base = "https://github.com/8bittts/yenchat/releases/download/v9.001";
		expect(feed.match(/<item>/g)).toHaveLength(1);
		expect(feed).toContain("<sparkle:version>9001</sparkle:version>");
		expect(feed).toContain(`url="${base}/yen-9001.dmg"`);
		expect(feed).toContain(`url="${base}/${DELTA}"`);
		expect(feed).toContain(`length="${IMAGE.length}"`);
		const signature = feed.match(
			/x-apple-diskimage"\s+sparkle:edSignature="([^"]+)"/,
		)?.[1];
		expect(signed(file("yen-9001.dmg"), signature ?? "")).toBe(true);
		expect(signed(file("version.json"), file("version.sig"))).toBe(true);
		const version = JSON.parse(file("version.json"));
		expect(version.url).toBe(`${base}/yen-9001.dmg`);
		expect(version.sha256).toBe(file("yen-9001.dmg.sha256").trim());
		expect(version.minOS).toBe("27.0");
	});

	test("refuses to publish even when a phase asks for it", () => {
		for (const call of [
			"ensure_github_release v9.001 title notes",
			`upload_github_release_asset_retry image '${at("package.json")}' v9.001`,
		]) {
			const r = spawnSync(
				"/bin/bash",
				[
					"-c",
					`FINALIZE_NO_UPLOAD=/x; GITHUB_RELEASES_REPO=x/y; source '${at(`${PHASES}/02-services.sh`)}'; ${call}`,
				],
				{ encoding: "utf8", env: environment() },
			);
			expect(r.status).not.toBe(0);
			expect(r.stdout).toContain("--no-upload refuses to publish");
		}
		expect(calls()).toBe("");
	});

	test("needs a new or empty folder outside public", () => {
		put("full/file", "x\n");
		for (const [args, reason] of [
			[["--no-upload"], "--no-upload needs a folder"],
			[["--no-upload", at("full")], "is not empty"],
			[["--no-upload", at("public/stable/new")], "public/stable"],
			[["--no-upload", at("package.json")], "is not a folder"],
		] as const) {
			const r = finalize(...args);
			expect(r.status).not.toBe(0);
			expect(r.out).toContain(reason);
		}
		expect(calls()).toBe("");
	});
});

test("a run without the option creates the release and uploads each file", () => {
	const r = finalize();
	expect(r.status, r.out).toBe(0);
	expect(calls()).toMatch(
		new RegExp(`^release create v9\\.001 .*--target ${commit}\\b`, "m"),
	);
	for (const name of ["yen-9001.dmg", "yen-9001.dmg.sha256", DELTA])
		expect(calls()).toMatch(
			new RegExp(`^release upload v9\\.001 \\S+/${name} `, "m"),
		);
	expect(r.out).toContain("Release packaged: v9.001");
});
