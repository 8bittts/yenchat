import { afterEach, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mustRun, REPO_ROOT } from "../scripts/rebuild/lib/host";

const skill = ".agents/skills/update-yen";
const command = `${skill}/scripts/theme-review.py`;
const digest = (s: string) => createHash("sha256").update(s).digest("hex");
const pin = "N-V-__8AAFUCCQBGdtWZXuZGHrEG2msdvZpadw2u4ZHhcADE";
const url = "https://deps.files.ghostty.org/ghostty-themes-release-test.tgz";
const zon = `.iterm2_themes = .{
    .url = "${url}",
    .hash = "${pin}",
},`;
const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0))
		rmSync(root, { recursive: true, force: true });
});
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "yen-794-"));
	roots.push(root);
	const file = (path: string) => join(root, path);
	const put = (path: string, text: string) =>
		writeFileSync(file(path), text, { mode: 0o700 });
	for (const path of [
		"scripts/lib",
		"bin",
		"yen-app",
		"yen-terminal/customizations/themes",
		"yen-terminal/ghostty",
		"tmp/skill-telemetry",
		"ghostty",
	])
		mkdirSync(file(path), { recursive: true });
	cpSync(join(REPO_ROOT, command), file(command), { recursive: true });
	const run = "tmp/skill-telemetry/yen-vendor-eval-run.id";
	put(run, "20261221T100000Z-1");
	put("upstream.zon", zon);
	const local = "yen-terminal/ghostty/build.zig.zon";
	const baseline = zon.replace("release-test", "release-baseline");
	put(local, baseline);
	put(
		"scripts/lib/upstream.sh",
		`upstream_newest_verified_commit_sha(){ echo ${"a".repeat(40)}; }
upstream_file_content(){ test "$1" = "${"a".repeat(40)}" && test "$2" = build.zig.zon && cat upstream.zon; }`,
	);
	put(
		"bin/curl",
		'#!/bin/bash\ncase "${!#}" in */ghostty-themes-release-baseline.tgz) cat baseline.tgz;; *) cat upstream.tgz;; esac\n',
	);
	put(
		"bin/zig",
		`#!/bin/bash
test "$1" = fetch && test -s "${"${!#}"}" && echo ${pin}
`,
	);
	put(
		"yen-terminal/customizations/theme-curated-manifest.txt",
		"Nord\nYEN\nYEN Default Style Dark\n",
	);
	put("yen-terminal/customizations/themes/YEN", "local");
	const records = ["Nord", "Gone", "Café", "YEN Default Style Dark"].map(
		(name) => ({ path: `yen/themes/${name}`, sha256: digest("original") }),
	);
	for (const row of records)
		put(
			row.path
				.replace("yen/themes/", "ghostty/")
				.replace("YEN Default", "Ghostty Default"),
			"original",
		);
	mustRun("/usr/bin/tar", ["-czf", "baseline.tgz", "ghostty"], {
		cwd: root,
		env: { ...process.env, COPYFILE_DISABLE: "1" },
	});
	rmSync(file("ghostty"), { recursive: true });
	mkdirSync(file("ghostty"));
	const manifest = JSON.stringify({
		themes: {
			zig_hash: pin,
			archive: url.replace("release-test", "release-baseline"),
			sha256: createHash("sha256")
				.update(readFileSync(file("baseline.tgz")))
				.digest("hex"),
		},
		files: records,
	});
	put("yen-app/share.json", manifest);
	const pack = () =>
		mustRun("/usr/bin/tar", ["-czf", "upstream.tgz", "ghostty"], {
			cwd: root,
			env: { ...process.env, COPYFILE_DISABLE: "1" },
		});
	for (const name of ["Nord", "YEN", "New", "Ghostty Default Style Dark"])
		put(`ghostty/${name}`, "changed");
	put("ghostty/Cafe\u0301", "original");
	pack();
	const call = (...args: string[]) => {
		const proc = spawnSync("python3", ["-I", file(command), ...args], {
			cwd: root,
			encoding: "utf8",
			env: { ...process.env, PATH: `${file("bin")}:${process.env.PATH}` },
		});
		return { status: proc.status, text: proc.stdout + proc.stderr };
	};
	return { file, put, call, run, manifest, pack, local, baseline };
}

test("full vendor runs always require a theme check, also before committing a vendor change", () => {
	for (const page of ["vendor-check", "vendor-commit"]) {
		const text = readFileSync(
			join(REPO_ROOT, skill, "references", `${page}.md`),
			"utf8",
		);
		expect(text).toContain("VC-02");
		expect(text).toContain("theme-review.py --check");
	}
});
test("only a listed, verified theme set can be kept for this run", () => {
	const { call, put, file, run, manifest, pack } = fixture();
	expect(call("--check").status).toBe(1);
	const report = call();
	expect(report.status, report.text).toBe(0);
	expect(report.text.split("\n").filter((x) => x.startsWith("THEME|"))).toEqual(
		[
			"THEME|removed|Gone",
			"THEME|added|New",
			"THEME|changed|Nord|picker",
			"THEME|added|YEN|override",
			"THEME|changed|YEN Default Style Dark|picker",
		],
	);
	const id = report.text.match(/review=([a-f0-9]{64})/)?.[1] ?? "";
	expect(id).toHaveLength(64);
	expect(call("--check").status).toBe(1);
	expect(call("--keep", digest("another")).status).toBe(1);
	expect(call("--keep", id).status).toBe(0);
	expect(call("--check").status).toBe(0);
	put("ghostty/New", "different bytes");
	pack();
	expect(call("--check").status).toBe(1);
	put("ghostty/New", "changed");
	pack();
	put(run, "20261221T110000Z-1");
	expect(call("--check").status).toBe(1);
	expect(call("--keep", id).status).toBe(1);
	expect(readFileSync(file("yen-app/share.json"), "utf8")).toBe(manifest);
	expect(
		readFileSync(file("yen-terminal/customizations/themes/YEN"), "utf8"),
	).toBe("local");
}, 30000);

test("an unchanged archive needs a fresh list but no decision", () => {
	const { call, put, file, pack } = fixture();
	for (const name of ["New", "YEN"]) rmSync(file(`ghostty/${name}`));
	for (const name of ["Gone", "Nord", "Ghostty Default Style Dark"])
		put(`ghostty/${name}`, "original");
	pack();
	expect(call("--check").status).toBe(1);
	const result = call();
	expect(result.text).toContain("changes=0");
	expect(call("--check").status).toBe(0);
	const listed = JSON.parse(readFileSync(file("yen-app/share.json"), "utf8"));
	put("yen-app/share.json", JSON.stringify({ ...listed, files: [] }));
	expect(call("--check").text).toContain("Expected bundled themes");
	expect(existsSync(file("yen-app/share/yen"))).toBe(false);
}, 15000);
test("ambiguous pins, missing signed commits and failed verification leave no usable receipt", () => {
	const { put, call } = fixture();
	for (const text of [
		"",
		zon.replace("deps.files.ghostty.org", "example.com"),
		zon.replace(pin, ""),
		`${zon}\n${zon}`,
		`// ${zon}`,
	]) {
		put("upstream.zon", text);
		expect(call().status, text).toBe(1);
	}
	put("upstream.zon", zon);
	put("bin/zig", "#!/bin/bash\necho other");
	expect(call().text).toContain("package hash");
	put(
		"scripts/lib/upstream.sh",
		"upstream_newest_verified_commit_sha(){ echo unsigned; }",
	);
	expect(call().text).toContain("signed commit");
}, 15000);

test("without an engine the direct pins still require a verified collection and a decision", () => {
	const { file, call, put, manifest } = fixture();
	rmSync(file("yen-terminal/ghostty"), { recursive: true });
	const report = call();
	expect(report.status, report.text).toBe(0);
	expect(report.text).toContain("changes=5 answer=pending");
	const id = report.text.match(/review=([a-f0-9]{64})/)?.[1] ?? "";
	expect(call("--check").text).toContain("Theme decision required");
	expect(call("--keep", id).status).toBe(0);
	expect(call("--check").status).toBe(0);

	const config = JSON.parse(manifest);
	for (const value of [undefined, "", "A".repeat(48)]) {
		config.themes.zig_hash = value;
		put("yen-app/share.json", JSON.stringify(config));
		expect(call("--check").status).toBe(1);
	}
	config.themes.zig_hash = pin;
	config.themes.archive = "https://example.com/other.tgz";
	put("yen-app/share.json", JSON.stringify(config));
	expect(call().text).toContain("Unexpected theme archive URL");
}, 15000);

test("an incomplete engine cannot pass as an absent engine", () => {
	const { file, local, call } = fixture();
	rmSync(file(local));
	expect(call().status).toBe(1);
});

test("the local package hash and archive digest must match the baseline", () => {
	const { put, local, baseline, call, manifest } = fixture();
	put(local, baseline.replace(pin, "A".repeat(48)));
	expect(call().status).toBe(1);
	put(local, baseline);
	const config = JSON.parse(manifest);
	config.themes.sha256 = null;
	put("yen-app/share.json", JSON.stringify(config));
	expect(call().status).toBe(1);
	config.themes.sha256 = "0".repeat(64);
	put("yen-app/share.json", JSON.stringify(config));
	expect(call().status).toBe(1);
});

test("trimmed picker names and local .yen overrides use the bundler's precedence", () => {
	const { file, put, call } = fixture();
	put(
		"yen-terminal/customizations/theme-curated-manifest.txt",
		" Nord  \nYEN\n",
	);
	rmSync(file("yen-terminal/customizations/themes/YEN"));
	put("yen-terminal/customizations/themes/YEN.yen", "local");
	const result = call();
	expect(result.text).toContain("THEME|added|YEN|override");
	expect(result.text).toContain("THEME|changed|Nord|picker");
});

test("the live inventory cannot change while the comparison downloads", () => {
	const { put, call, file } = fixture();
	put(
		"bin/zig",
		`#!/bin/bash
echo '{}' > "${file("yen-app/share.json")}"
echo ${pin}
`,
	);
	expect(call().status).toBe(1);
});

test("a linked theme or two entries with the same bundled name stop review", () => {
	const { file, put, call, pack } = fixture();
	symlinkSync("Nord", file("ghostty/link"));
	pack();
	expect(call().text).toContain("Unexpected theme entry");
	rmSync(file("ghostty/link"));
	put("ghostty/YEN Default Style Dark", "duplicate");
	pack();
	expect(call().text).toContain("Duplicate theme name");
});

test("the vendor summary checks the collection again after an update", () => {
	const { file, put, call, pack } = fixture();
	const script = `${skill}/scripts/eval-phase.sh`;
	cpSync(join(REPO_ROOT, script), file(script));
	const evaluate = (action: string, ...args: string[]) =>
		spawnSync("/bin/bash", [file(script), action, "yen-vendor", ...args], {
			cwd: file("."),
			encoding: "utf8",
			env: {
				...process.env,
				YEN_SKILL_EVAL_HEARTBEAT_SECONDS: "0",
				PATH: `${file("bin")}:${process.env.PATH}`,
			},
		});
	const review = `python3 -I ${command} --check`;
	const check = (id: string, cmd: string) => evaluate("check", id, id, cmd);
	expect(evaluate("begin").status).toBe(0);
	expect(check("VC-01", "true").status).toBe(0);
	const id = call().text.match(/review=([a-f0-9]{64})/)?.[1] ?? "";
	expect(check("VC-02", review).status).toBe(1);
	expect(evaluate("summary").status).toBe(1);
	expect(call("--keep", id).status).toBe(0);
	expect(check("VC-02", review).status).toBe(0);
	expect(evaluate("summary").status).toBe(0);
	expect(check("VU-01", "true").status).toBe(0);
	expect(evaluate("summary").status).toBe(1);
	expect(check("VK-04", review).status).toBe(0);
	expect(evaluate("summary").status).toBe(0);
	put("ghostty/New", "another change");
	pack();
	expect(check("VK-04", review).status).toBe(1);
	expect(evaluate("summary").status).toBe(1);
}, 30000);
