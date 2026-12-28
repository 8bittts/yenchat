import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const { scripts } = JSON.parse(
	readFileSync(join(root, "package.json"), "utf8"),
) as { scripts: Record<string, string> };

// An incremental run trusts tsconfig.tsbuildinfo, and a stale one once hid a
// missing export from `bun run check`.
test("the type check finds an error that a stale tsbuildinfo hides", () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-type-check-")));
	const run = (command: string) =>
		spawnSync("/bin/bash", ["-c", command], {
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				PATH: `${join(root, "node_modules/.bin")}:${process.env.PATH}`,
			},
		});
	try {
		writeFileSync(
			join(dir, "tsconfig.json"),
			JSON.stringify({
				compilerOptions: { incremental: true, noEmit: true, types: [] },
				files: ["wrong.ts"],
			}),
		);
		writeFileSync(
			join(dir, "wrong.ts"),
			'export const count: number = "one";\n',
		);
		expect(run("tsc --noEmit").stdout).toContain("TS2322");
		const state = join(dir, "tsconfig.tsbuildinfo");
		const saved = JSON.parse(readFileSync(state, "utf8"));
		expect(saved.semanticDiagnosticsPerFile).toBeDefined();
		saved.semanticDiagnosticsPerFile = undefined;
		writeFileSync(state, JSON.stringify(saved));
		expect(run("tsc --noEmit").status).toBe(0);

		const check = run(scripts["type-check"] ?? "");
		expect(check.stdout).toContain("TS2322");
		expect(check.status).not.toBe(0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
