import { afterAll, beforeAll, expect } from "bun:test";
import { spawnSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A loaded Mac needs minutes for a compile that takes a second alone. */
export const SWIFT_BUILD_LIMIT_MS = 300_000;

const repoRoot = join(import.meta.dir, "../..");

/**
 * Compiles repository sources and generated files into `<folder>/program`.
 * The compiler keeps its modules in the user's own module cache: a new cache
 * for each build costs 10 times the compile itself.
 */
export function buildSwift(
	folder: string,
	sources: string[],
	generated: Record<string, string>,
	flags = ["-swift-version", "5"],
): string {
	const written = Object.entries(generated).map(([name, text]) => {
		const path = join(folder, name);
		writeFileSync(path, text);
		return path;
	});
	const program = join(folder, "program");
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			...["swiftc", ...flags, "-suppress-warnings", "-o", program],
			...[...sources.map((path) => join(repoRoot, path)), ...written],
		],
		{ encoding: "utf8" },
	);
	expect(built.status, built.stderr).toBe(0);
	return program;
}

/**
 * Shipped sources with a test's own `main.swift`, built once for the test file
 * in a scratch folder that goes when the file ends.
 */
export class SwiftProgram {
	readonly root = realpathSync(mkdtempSync(join(tmpdir(), "yen-swift-")));

	constructor(sources: string[], main: () => string, flags?: string[]) {
		beforeAll(() => {
			buildSwift(this.root, sources, { "main.swift": main() }, flags);
		}, SWIFT_BUILD_LIMIT_MS);
		afterAll(() => rmSync(this.root, { recursive: true, force: true }));
	}

	/** What the program prints for these arguments; it must end with status 0. */
	run(args: string[], env: NodeJS.ProcessEnv = process.env): string {
		const ran = spawnSync(join(this.root, "program"), args, {
			encoding: "utf8",
			env,
			timeout: 120_000,
		});
		expect(ran.status, ran.stderr).toBe(0);
		return ran.stdout;
	}
}
