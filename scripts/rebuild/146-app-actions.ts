// Runs the executable of a built app for each recorded `+action` answer, in private homes and without a window.
//
// Usage: bun scripts/rebuild/146-app-actions.ts <YEN.app>
//
// CLIAnswersTests.swift compares the same record inside a test process. Only the
// executable shows its own argument handling, its exit status and its bundled files.
// A case without an action would open a window, and a case on a terminal needs the
// recorder's, so both are left out and counted.
import { spawnSync } from "node:child_process";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { provideShare } from "./lib/app-share";
import { type CliAnswer, type CliCase, CliHome } from "./lib/cli-home";
import { mustPlistValue, REPO_ROOT } from "./lib/host";

type Recorded = CliCase & CliAnswer;

export const RECORD = "yen-vt/Tests/YenVTTests/CLIAnswers.json";
const REPORTS = "Library/Logs/DiagnosticReports";
const SUPPORT = { YEN_CLI_SUPPORT_ACTIONS: "1" };

export function recorded(): Recorded[] {
	return JSON.parse(readFileSync(join(REPO_ROOT, RECORD), "utf8"));
}

/** The build lines name parts that this app does not have. */
const comparable = (text: string, version: string) =>
	text.startsWith("YEN ") && text.includes("\nBuild Config\n")
		? text
				.slice(0, text.indexOf("\nBuild Config\n"))
				.replaceAll("2.0.0", version)
		: text;

/** The first line that differs, for a finding of one line. */
function difference(found: string, wanted: string) {
	const [ours, theirs] = [found.split("\n"), wanted.split("\n")];
	const at = theirs.findIndex((line, index) => line !== ours[index]);
	const line = at < 0 ? theirs.length : at;
	return `line ${line + 1} is ${JSON.stringify(ours[line])}, not ${JSON.stringify(theirs[line])}`;
}

export function answerFindings(
	wanted: Recorded,
	found: CliAnswer,
	version: string,
): string[] {
	const name = [
		...Object.entries(wanted.env ?? {}).map(
			([key, value]) => `${key}=${value}`,
		),
		...wanted.args,
	].join(" ");
	const texts: [string, string | null, string | null][] = [
		["output", comparable(found.out, version), comparable(wanted.out, version)],
		["error output", found.err, wanted.err],
		...Object.entries(wanted.after ?? {}).map(
			([file, text]): [string, string | null, string | null] => [
				file,
				found.after?.[file] ?? null,
				text,
			],
		),
	];
	return [
		...(found.status === wanted.status
			? []
			: [`${name}: status ${found.status}, not ${wanted.status}`]),
		...texts
			.filter(([, ours, theirs]) => ours !== theirs)
			.map(
				([part, ours, theirs]) =>
					`${name}: ${part}: ${difference(ours ?? "(no file)", theirs ?? "(no file)")}`,
			),
	];
}

const day = (ago: number) =>
	new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);

/** The action and gate 12 must name the same reports of YEN, and none of another app. */
async function crashFindings(home: CliHome): Promise<string[]> {
	const yen = [`yen-${day(0)}-101500.ips`, `yen-${day(1)}-090000.ips`];
	const others = [`Safari-${day(0)}-101500.ips`, `yenverify-${day(0)}-1.ips`];
	const files = Object.fromEntries(
		[...yen, ...others].map((name) => [
			`${REPORTS}/${name}`,
			'{"app_name":"yen","bug_type":"309"}\n{}\n',
		]),
	);
	const listed = await home.run({
		args: ["+crash-report"],
		env: SUPPORT,
		files,
	});
	const root = mkdtempSync(join(tmpdir(), "yen-crash-pair-"));
	try {
		mkdirSync(join(root, REPORTS), { recursive: true });
		for (const [name, text] of Object.entries(files))
			writeFileSync(join(root, name), text);
		const gate = spawnSync(
			"/bin/bash",
			[join(REPO_ROOT, "scripts/manual/12-check-recent-crashes.sh")],
			{
				encoding: "utf8",
				env: {
					NODE_ENV: "test",
					HOME: root,
					PATH: "/usr/bin:/bin",
					YEN_SHIPPED_ZMX: join(root, "no-zmx"),
					YEN_TRIAGED_CRASHES_FILE: join(root, "triaged"),
				},
			},
		);
		const names = (text: string) =>
			[...text.matchAll(/[\w-]+\.ips/g)].map(([name]) => name).sort();
		const wanted = [...yen].sort().join(", ");
		return [
			["+crash-report", names(listed.out).join(", ")],
			["gate 12", names(gate.stdout).join(", ")],
		]
			.filter(([, found]) => found !== wanted)
			.map(([who, found]) => `${who} names "${found}", not "${wanted}"`);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

/** The release gate 05 asks the same of the signed app. */
function copyOnSelectFindings(program: string): string[] {
	const check = spawnSync(
		"/bin/bash",
		[
			"-c",
			'source "$1"; copy_on_select_compat_check "$2"',
			"bash",
			join(REPO_ROOT, "scripts/lib/copy-on-select-compat.sh"),
			program,
		],
		{
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: "/usr/bin:/bin", TMPDIR: tmpdir() },
		},
	);
	return check.status === 0 && check.stdout === ""
		? []
		: [check.stdout.trim() || `copy-on-select check: status ${check.status}`];
}

/** Without a resource folder of its own, the app must use the themes and fonts of its bundle. */
async function bundleFindings(app: string, home: CliHome, themes: string[]) {
	const findings: string[] = [];
	const listed = await home.run({ args: ["+list-themes", "--path"] });
	const folder = join(app, "Contents/Resources/yen/themes");
	const found = new Set(
		listed.out
			.split("\n")
			.flatMap((line) => line.split(` (resources) ${folder}/`)[1] ?? []),
	);
	const missing = themes.filter((name) => !found.has(name));
	if (themes.length === 0 || missing.length > 0 || found.size !== themes.length)
		findings.push(
			`+list-themes names ${found.size} themes of the bundle, not ${themes.length}; missing: ${missing.slice(0, 5).join(", ")}`,
		);
	return findings;
}

export async function appActionFindings(
	path: string,
	cases: Recorded[],
	themes: string[],
) {
	const app = resolve(path);
	const version = mustPlistValue(app, "CFBundleShortVersionString");
	const program = join(
		app,
		"Contents/MacOS",
		mustPlistValue(app, "CFBundleExecutable"),
	);
	const plain = new CliHome(program, {
		YEN_RESOURCES_DIR: "$HOME/no-resources",
	});
	const bundled = new CliHome(program);
	try {
		// Alone and first: an executable that knows no action opens a window for each case.
		const first = await plain.run({ args: ["+version"] });
		if (first.status !== 0 || !first.out.startsWith(`YEN ${version}\n`))
			return [
				`+version: status ${first.status}, ${difference(first.out, `YEN ${version}`)}`,
			];
		await plain.prepare();
		// AppKit reads these words from the original arguments, so an action after them still counts.
		const preference = await plain.run({
			args: ["-com.yenchat.yen.test", "1", "+version"],
		});
		const answers = await plain.all(cases);
		return [
			...(preference.out === first.out && preference.status === 0
				? []
				: ["+version after a preference has another answer"]),
			...cases.flatMap((wanted, index) => {
				const found = answers[index];
				return found ? answerFindings(wanted, found, version) : ["no answer"];
			}),
			...(await bundleFindings(app, bundled, themes)),
			...(await crashFindings(bundled)),
			...copyOnSelectFindings(program),
		];
	} finally {
		plain.close();
		bundled.close();
	}
}

if (import.meta.main) {
	const app = process.argv[2];
	if (!app) throw new Error("Usage: 146-app-actions.ts <YEN.app>");
	const all = recorded();
	const cases = all.filter(
		({ status, columns }) => status !== null && !columns,
	);
	const sources = [
		join(await provideShare(), "yen/themes"),
		join(REPO_ROOT, "yen-terminal/customizations/themes"),
	];
	const themes = [...new Set(sources.flatMap((folder) => readdirSync(folder)))];
	const findings = await appActionFindings(app, cases, themes);
	for (const finding of findings) console.log(finding);
	console.log(
		`RAN|app-actions|answers=${cases.length} left_out=${all.length - cases.length} themes=${themes.length} findings=${findings.length}`,
	);
	if (cases.length === 0 || findings.length > 0) process.exitCode = 1;
}
