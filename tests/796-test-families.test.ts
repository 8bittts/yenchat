import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// `_docs/16-rebuild.md` names the tests and the failing control of each test
// family that a direct pane needs. A renamed or deleted test must not leave a
// family that only looks covered.

const root = join(import.meta.dir, "..");
const folders = [
	"yen-vt/Tests/YenVTTests",
	"yen-terminal/overlays/macos/Tests/Terminal",
];
const swift = folders
	.flatMap((folder) =>
		readdirSync(join(root, folder))
			.filter((file) => file.endsWith(".swift"))
			.map((file) => readFileSync(join(root, folder, file), "utf8")),
	)
	.join("\n");
const numbered = readdirSync(join(root, "tests"));

function rows(): { family: string; tests: string; control: string }[] {
	const text = readFileSync(join(root, "_docs/16-rebuild.md"), "utf8");
	const section = text.split("#### Test families of a direct pane\n")[1] ?? "";
	return (section.split(/^#### /m)[0] ?? "")
		.split("\n")
		.filter((line) => /^\| \d/.test(line))
		.map((line) => line.split("|").map((cell) => cell.trim()))
		.map(([, family = "", tests = "", control = ""]) => ({
			family,
			tests,
			control,
		}));
}

function missing(cell: string): string[] {
	const names = [...cell.matchAll(/`([^`]+)`/g)].map(([, name = ""]) => name);
	return names.filter((name) => {
		if (/^\d+$/.test(name))
			return !numbered.some((file) => file.startsWith(`${name}-`));
		const [suite = "", method = ""] = name.split(".");
		const bodies = swift.match(
			new RegExp(
				`^(?:\\w+ )*(?:struct|class|extension) ${suite}\\b[^]*?^\\}`,
				"gm",
			),
		);
		return !new RegExp(`func ${method}\\b`).test(bodies?.join("\n") ?? "");
	});
}

test("each family of the switch to direct panes is in the table once", () => {
	const numbers = rows().map(({ family }) => Number.parseInt(family, 10));
	const later = [22, 25];
	const all = Array.from({ length: 27 }, (_, index) => index + 1);
	expect(numbers).toEqual(all.filter((number) => !later.includes(number)));
});

test("each named test exists, and a covered family names a test and a control", () => {
	for (const { family, tests, control } of rows()) {
		expect(missing(tests + control), family).toEqual([]);
		if (tests.startsWith("Open:")) continue;
		expect(tests, family).toContain("`");
		expect(control, family).toContain("`");
	}
});

test("a name that no source holds is found", () => {
	expect(missing("`EffectReplyTests.sizeReport`, `735`")).toEqual([]);
	expect(
		missing("`EffectReplyTests.gone`, `NoTests.sizeReport`, `999`"),
	).toHaveLength(3);
});
