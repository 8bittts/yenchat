import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { readRows, STATE_ROWS } from "../scripts/rebuild/60-persisted-state";
import { FLOOR_ROWS } from "../scripts/rebuild/61-below-floor";
import { ACCEPTANCE_ROWS } from "../scripts/rebuild/63-upgrade-acceptance";
import {
	commitSurfaces,
	surfaceMap,
} from "../scripts/rebuild/lib/upgrade-shipping";
import { cliRuns } from "../scripts/rebuild/lib/upgrade-state";

// A surface's reader or writer in the CLI runs the files it sources, so a
// change to one of those files changes what the surface stores or reads
// (_docs/16-rebuild.md → Shipping branch). The UPS rows name them in `runs`,
// which 60 derives from the CLI's own source and dispatch lines.

const root = join(import.meta.dir, "..");
const committedMap = () =>
	surfaceMap(
		readRows(root, STATE_ROWS),
		readRows(root, FLOOR_ROWS),
		readRows(root, ACCEPTANCE_ROWS),
	);

describe("the committed surface map", () => {
	test("a change to an IDE module that writes the IDE records reaches their surface", () => {
		const map = committedMap();
		expect(map.files.get("yen-cli/lib/ide/timeline.sh")).toContain(
			"UPS-home.ide-records",
		);
		// The product commit that changed only yen-cli/lib/ide/lsp.sh, as 64 sees it.
		const commit = "1c0a1a46c8a802c558287e2dc0b21060fa93d31c";
		const touched = commitSurfaces(
			root,
			[{ commit, paths: ["yen-cli/lib/ide/lsp.sh"], subject: "" }],
			map,
		);
		expect(touched[commit]).toContain("UPS-home.ide-records");
	});
});

describe("the files a CLI file runs", () => {
	const tree: Record<string, string> = {
		"yen-cli/commands/core/x": [
			'source "${YEN_LIB}/init.sh"',
			"yen_require tools",
			"ide_require_module_list common lsp ;;",
			'ide_require_module "missing"',
			'/bin/bash "$YEN_LIB/watch.sh" a b',
			'"${YEN_CMD_DIR}/core/yengit" status',
			'exec "${YEN_CMD_DIR}/core/${cmd}" "$@"',
		].join("\n"),
		"yen-cli/lib/init.sh": 'source "${YEN_LIB_DIR}/common.sh"\n',
		"yen-cli/lib/common.sh": "",
		"yen-cli/lib/tools.sh": "",
		"yen-cli/lib/watch.sh": "",
		"yen-cli/lib/unused.sh": "",
		"yen-cli/lib/ide/common.sh": "",
		"yen-cli/lib/ide/lsp.sh": 'printf "%s/helper.py\\n" "${IDE_MODULE_DIR}"\n',
		"yen-cli/lib/ide/helper.py": "",
		"yen-cli/commands/core/yengit": "",
		"yen-cli/commands/core/other": "",
	};
	const read = (path: string) => tree[path] ?? null;

	test("follow each source and dispatch line of the CLI, and no name built from a variable", () => {
		expect(cliRuns(read, ["yen-cli/commands/core/x"])).toEqual([
			"yen-cli/commands/core/yengit",
			"yen-cli/lib/common.sh",
			"yen-cli/lib/ide/common.sh",
			"yen-cli/lib/ide/helper.py",
			"yen-cli/lib/ide/lsp.sh",
			"yen-cli/lib/init.sh",
			"yen-cli/lib/tools.sh",
			"yen-cli/lib/watch.sh",
		]);
	});

	test("leave out the entries themselves and every file that is not the CLI's", () => {
		expect(
			cliRuns(read, [
				"yen-cli/lib/init.sh",
				"yen-cli/lib/common.sh",
				"yen-terminal/overlays/macos/Sources/X.swift",
			]),
		).toEqual([]);
	});

	test("the committed IDE surfaces name every file of the IDE router's folder that the router reaches", () => {
		const rows = readRows(root, STATE_ROWS);
		for (const id of ["UPS-home.ide-records", "UPS-home.agents"]) {
			const runs = rows.find((r) => r.id === id)?.runs as string[];
			expect([id, runs.includes("yen-cli/lib/ide/timeline.sh")]).toEqual([
				id,
				true,
			]);
			expect([id, runs.includes("yen-cli/lib/init.sh")]).toEqual([id, true]);
		}
	});
});
