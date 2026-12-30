import {
	afterEach,
	beforeEach,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	appActionFindings,
	recorded,
} from "../scripts/rebuild/146-app-actions";

// 146-app-actions.ts judges the executable of a built app. A stand-in app shows
// that each fault of such an executable is found, without a build.

setDefaultTimeout(60_000);

let root: string;
let app: string;
const THEMES = ["Dark", "Light One"];

/** Answers as YEN does, for the few actions below, and notes each start. */
const PROGRAM = `#!/bin/bash
echo "$*" >> "\${0%/MacOS/*}/starts"
[ "$1" = -com.yenchat.yen.test ] && shift 2
case "$1" in
+version) printf 'YEN 9.1\\n\\nVersion\\n  - version: 9.1\\nBuild Config\\n  - other\\n' ;;
+validate-config) echo "$HOME/Library/Application Support/com.yenchat.yen/config.yen:1:private-home: unknown field" ;;
+boo) echo "error: +boo is internal" >&2; exit 2 ;;
+list-themes)
	cd "\${0%/MacOS/*}/Resources/yen/themes" || exit 1
	for theme in *; do echo "$theme (resources) $PWD/$theme"; done ;;
+crash-report)
	cd "$HOME/Library/Logs/DiagnosticReports" || exit 1
	for report in yen-*.ips; do echo "$report (now)"; done ;;
+show-config)
	value=$(sed -n 's/^copy-on-select = //p' "$HOME/Library/Application Support/com.yenchat.yen/config.yen")
	[ "$value" = true ] && value=both || value=none
	echo "copy-on-select = $value" ;;
*) exit 1 ;;
esac
`;
const answers = [
	{
		args: ["+version"],
		status: 0,
		out: "YEN 2.0.0\n\nVersion\n  - version: 2.0.0\nBuild Config\n  - engine\n",
		err: "",
	},
	{ args: ["+boo"], status: 2, out: "", err: "error: +boo is internal\n" },
];

const program = () => join(app, "Contents/MacOS/yen");
const write = (text: string) => writeFileSync(program(), text, { mode: 0o755 });
const starts = () =>
	readFileSync(join(app, "Contents/starts"), "utf8").trim().split("\n");
const broken = (from: string, to: string) => {
	expect(PROGRAM.split(from)).toHaveLength(2);
	write(PROGRAM.replace(from, to));
	return appActionFindings(app, answers, THEMES);
};

beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "yen-805-")));
	app = join(root, "YEN.app");
	mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
	mkdirSync(join(app, "Contents/Resources/yen/themes"), { recursive: true });
	for (const name of THEMES)
		writeFileSync(join(app, "Contents/Resources/yen/themes", name), "");
	writeFileSync(
		join(app, "Contents/Info.plist"),
		`<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleExecutable</key><string>yen</string>
<key>CFBundleShortVersionString</key><string>9.1</string>
</dict></plist>
`,
	);
	write(PROGRAM);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("an app that answers as the record has no finding, and the build lines may differ", async () => {
	expect(await appActionFindings(app, answers, THEMES)).toEqual([]);
});

test("a changed answer and a changed status are named", async () => {
	expect(await broken("is internal", "is hidden")).toEqual([
		'+boo: error output: line 1 is "error: +boo is hidden", not "error: +boo is internal"',
	]);
	expect(await broken("exit 2", "exit 0")).toEqual(["+boo: status 0, not 2"]);
});

test("a theme that is missing in the bundle is named", async () => {
	rmSync(join(app, "Contents/Resources/yen/themes/Light One"));
	expect(await appActionFindings(app, answers, THEMES)).toEqual([
		"+list-themes names 1 themes of the bundle, not 2; missing: Light One",
	]);
	expect(await appActionFindings(app, answers, [])).toHaveLength(1);
});

test("a preference before the action does not hide it", async () => {
	expect(await broken("= -com.yenchat.yen.test ]", "= never ]")).toEqual([
		"+version after a preference has another answer",
	]);
});

test("a crash list with the report of another app is refused", async () => {
	const [finding] = await broken("in yen-*.ips", "in *.ips");
	expect(finding).toMatch(/^\+crash-report names "Safari-/);
});

test("an app that keeps a selection from the system clipboard is refused", async () => {
	expect(await broken("value=both", "value=primary")).toEqual([
		"copy-on-select = true resolved to 'primary', expected 'both'",
	]);
});

test("an app that knows no action starts once, because each start would open a window", async () => {
	expect(await broken("+version)", "+other)")).toHaveLength(1);
	expect(starts()).toEqual(["+version"]);
});

test("an app that reads another home is refused before the other cases", async () => {
	await expect(
		broken('echo "$HOME/Library', 'echo "/Users/dev/Library'),
	).rejects.toThrow();
	expect(starts()).toHaveLength(2);
});

test("the record holds the answers of the hidden actions", () => {
	const cases = recorded().filter(({ status }) => status === 2);
	for (const name of ["+boo", "+show-config", "+crash-report"])
		expect(
			cases.some(({ args }) => args.join() === name),
			name,
		).toBe(true);
});
