import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { ENGINE_DIR } from "../../lib/third-party-components";
import { type CliAnswer, type CliCase, CliHome } from "./cli-home";
import { REPO_ROOT } from "./host";
import { CRASH_HELP, GUIDE_LINK, linkHelp } from "./vt-cli-help";

const FRAMEWORKS =
	"AppKit Carbon CoreText CoreGraphics CoreVideo IOKit IOSurface Metal MetalKit QuartzCore UniformTypeIdentifiers";

/** The program returns this when the arguments name no action. */
const NO_ACTION = 200;
/** It returns this when its terminal failed. */
const NO_TERMINAL = 201;

/** Ends each step in the output of a case with keys. */
export const STEP = "\x1e";
/** Starts a step that draws no frame. */
export const SILENT = "\x1d";

/** The `+actions` of the pinned engine, linked as the host app links it. */
export class CliOracle extends CliHome {
	constructor() {
		super("");
		this.program = join(this.root, "oracle");
		const kit = join(
			REPO_ROOT,
			ENGINE_DIR,
			"macos/YENKit.xcframework/macos-arm64",
		);
		const built = spawnSync(
			"/usr/bin/xcrun",
			[
				...["clang", "-o", this.program, "-I", join(kit, "Headers")],
				join(REPO_ROOT, "scripts/rebuild/lib/vt-cli-oracle.c"),
				...[join(kit, "libyen-internal.a"), "-lc++"],
				...FRAMEWORKS.split(" ").flatMap((name) => ["-framework", name]),
			],
			{ encoding: "utf8" },
		);
		assert.equal(built.status, 0, built.stderr);
	}

	protected override environment(input: CliCase) {
		return {
			...(input.columns ? { ORACLE_COLUMNS: `${input.columns}` } : {}),
			...(input.rows ? { ORACLE_ROWS: `${input.rows}` } : {}),
			...(input.steps ? { ORACLE_STEPS: input.steps.join(STEP) } : {}),
		};
	}

	protected override steady(text: string) {
		return super.steady(
			text
				.replace(CRASH_HELP.engine, CRASH_HELP.yen)
				.replace(GUIDE_LINK.engine, GUIDE_LINK.yen),
		);
	}

	override async run(input: CliCase): Promise<CliAnswer> {
		const answer = await super.run(input);
		assert(
			answer.status !== NO_TERMINAL,
			`No terminal: ${input.args.join(" ")}`,
		);
		if (answer.status === NO_ACTION) answer.status = null;
		if (["+explain-config", "+show-config"].includes(input.args[0] ?? ""))
			answer.out = linkHelp(answer.out);
		return answer;
	}
}
