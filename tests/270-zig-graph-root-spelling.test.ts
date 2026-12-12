// The Zig build graph of a tree reached through a symbolic link
// (`_docs/16-rebuild.md` → Source inventory): Xcode records the build root as
// it was reached (`/var/folders/...`), while Zig records the resolved path
// (`/private/var/folders/...`). Both spellings name the same tree, so an input
// under either is a tree file, checked by its digest.

import { afterAll, describe, expect, test } from "bun:test";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { dependencyInputs } from "../scripts/rebuild/lib/xcode-graph";
import { zigContentDigest } from "../scripts/rebuild/lib/zig-cache";
import { readZigGraph } from "../scripts/rebuild/lib/zig-graph";

const scratch: string[] = [];
afterAll(() => {
	for (const dir of scratch) rmSync(dir, { recursive: true, force: true });
});

/** One finalized manifest entry with prefix 0 (an absolute path). */
function manifest(path: string, bytes: Uint8Array): Buffer {
	const head = Buffer.alloc(41);
	head.writeBigUInt64LE(BigInt(bytes.length), 0);
	Buffer.from(zigContentDigest(bytes), "hex").copy(head, 24);
	head[40] = 0;
	return Buffer.concat([head, Buffer.from(`${path}\0`), Buffer.from([0])]);
}

/** A tree with one C source and a manifest naming it by `spelling` of the tree. */
function fixture(spell: (real: string) => string): {
	tree: string;
	link: string;
	real: string;
} {
	const base = realpathSync(mkdtempSync(join(tmpdir(), "yen-zig-graph-")));
	scratch.push(base);
	const real = join(base, "real");
	const link = join(base, "link");
	mkdirSync(join(real, "src"), { recursive: true });
	symlinkSync(real, link);
	const source = new TextEncoder().encode("int main(void) { return 0; }\n");
	writeFileSync(join(real, "src/main.c"), source);
	mkdirSync(join(real, ".zig-cache/h"), { recursive: true });
	mkdirSync(join(real, ".yen-zig-global-cache/h"), { recursive: true });
	writeFileSync(
		join(real, ".zig-cache/h", "0".repeat(32)),
		manifest(`${spell(real)}/src/main.c`, source),
	);
	return { tree: real, link, real };
}

describe("the Zig graph under either spelling of the build root", () => {
	test("a manifest under the build root as Xcode names it is a tree file", () => {
		const { tree, link } = fixture((real) => real.replace(/real$/, "link"));
		const graph = readZigGraph(tree, link);
		expect(graph.uses).toEqual([{ path: "src/main.c", unit: "zig:c-object" }]);
		expect(graph.verifiedFiles).toBe(1);
		expect(graph.systemInputs).toBe(0);
	});

	test("a manifest under the resolved build root is the same tree file", () => {
		const { tree, link } = fixture((real) => real);
		const graph = readZigGraph(tree, link);
		expect(graph.uses).toEqual([{ path: "src/main.c", unit: "zig:c-object" }]);
		expect(graph.verifiedFiles).toBe(1);
		expect(graph.systemInputs).toBe(0);
	});

	test("a path outside both spellings stays a system input", () => {
		const { tree, link } = fixture(() => "/usr/include");
		const graph = readZigGraph(tree, link);
		expect(graph.uses).toEqual([]);
		expect(graph.systemInputs).toBe(1);
	});
});

describe("the Xcode dependency files under either spelling of the build root", () => {
	/** A tree whose one dependency file names the copied engine header by `spelling`. */
	function xcodeFixture(spell: (real: string) => string): {
		tree: string;
		link: string;
	} {
		const base = realpathSync(mkdtempSync(join(tmpdir(), "yen-xcode-graph-")));
		scratch.push(base);
		const real = join(base, "real");
		const link = join(base, "link");
		const objects = join(
			real,
			"macos/build/YEN.build/ReleaseLocal/YEN.build/Objects-normal/arm64",
		);
		mkdirSync(objects, { recursive: true });
		mkdirSync(join(real, "include"), { recursive: true });
		mkdirSync(join(real, "macos/build/ReleaseLocal/include"), {
			recursive: true,
		});
		symlinkSync(real, link);
		writeFileSync(join(real, "include/yen.h"), "int yen(void);\n");
		writeFileSync(
			join(real, "macos/build/ReleaseLocal/include/yen.h"),
			"int yen(void);\n",
		);
		writeFileSync(
			join(objects, "YEN-primary.d"),
			`dependencies: \\\n  ${spell(real)}/macos/build/ReleaseLocal/include/yen.h \\\n  /usr/include/stdio.h\n`,
		);
		return { tree: real, link };
	}

	test("the copied header under the build root as Xcode names it is the engine header", () => {
		const { tree, link } = xcodeFixture((real) =>
			real.replace(/real$/, "link"),
		);
		expect(dependencyInputs(tree, link, "YEN")).toEqual(["include/yen.h"]);
	});

	test("the copied header under the resolved build root is the same engine header", () => {
		const { tree, link } = xcodeFixture((real) => real);
		expect(dependencyInputs(tree, link, "YEN")).toEqual(["include/yen.h"]);
	});
});
