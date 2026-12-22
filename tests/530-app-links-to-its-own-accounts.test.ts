import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// `yen-org` is a GitHub account that YEN does not own. The rename of upstream's
// comments leaves it in some of them, but a link the app can open must never
// lead there. The feed's version text must not build a link either.

const roots = [
	"yen-app/inherited/macos/Sources",
	"yen-terminal/overlays/macos/Sources",
];

test("no app code builds a link to an account that is not YEN's", () => {
	const files = roots.flatMap((root) =>
		readdirSync(join(process.cwd(), root), {
			recursive: true,
			encoding: "utf8",
		})
			.filter((name) => name.endsWith(".swift"))
			.map((name) => join(root, name)),
	);
	expect(files.length).toBeGreaterThan(200);
	const links = files.flatMap((file) =>
		readFileSync(join(process.cwd(), file), "utf8")
			.split("\n")
			.filter((line) => !line.trim().startsWith("//"))
			.filter((line) => line.includes("github.com/yen-org"))
			.map((line) => `${file}: ${line.trim()}`),
	);
	expect(links).toEqual([]);
});
