// Archive every build input of the reference release and rebuild the app and
// zmx from that archive alone, with no network (`_docs/16-rebuild.md` →
// Rollback archive).
//
// Usage:
//   bun scripts/rebuild/07-rollback-archive.ts --collect <empty dir> --zig-cache <dir> --scratch <empty dir> [--inputs <dir>]
//     Fills the archive and writes rebuild/build/rollback/archive.json. The Zig
//     cache holds the pinned packages; each must hash to its pinned name.
//   bun scripts/rebuild/07-rollback-archive.ts --verify <archive dir>
//     Checks an archive against the committed manifest.
//   bun scripts/rebuild/07-rollback-archive.ts --build --archive <dir> --work <dir> --name <letter>
//     Verifies the archive, then builds <work>/root-<letter> under sandbox-exec
//     and writes rebuild/build/rollback/offline-root.json.
//   bun scripts/rebuild/07-rollback-archive.ts --compare --out <root>/out --archive <dir> --scratch <dir>
//     Compares the offline app with the released one and zmx with the pinned
//     one, and writes rebuild/build/rollback/bundles.json. Runs no file of them.
//   bun scripts/rebuild/07-rollback-archive.ts --controls --archive <dir> --work <dir>
//     Runs --build on three changed copies of the archive; each must fail
//     before a root exists, for its own reason.
//   bun scripts/rebuild/07-rollback-archive.ts --remove --work <dir> --name <letter>
//   bun scripts/rebuild/07-rollback-archive.ts --check
//     Judges the committed records; needs no archive, root or network.
// Prints RAN|rollback-<mode>|..., or FAIL|rollback|<reason> and exit 1.

import {
	collectMode,
	compareMode,
	controlsMode,
	verifyMode,
} from "./lib/rollback-modes";
import { checkMode } from "./lib/rollback-record";
import { buildMode, insideMode, removeMode } from "./lib/rollback-run";

const MODES: Record<string, () => void> = {
	"--build": buildMode,
	"--check": checkMode,
	"--collect": collectMode,
	"--compare": compareMode,
	"--controls": controlsMode,
	"--inside": insideMode,
	"--remove": removeMode,
	"--verify": verifyMode,
};

if (import.meta.main) {
	try {
		const chosen = Object.keys(MODES).filter((m) => process.argv.includes(m));
		const mode = MODES[chosen[0] ?? ""];
		if (chosen.length !== 1 || !mode)
			throw new Error(`give one mode of ${Object.keys(MODES).join(", ")}`);
		mode();
	} catch (error) {
		console.error(`FAIL|rollback|${(error as Error).message}`);
		process.exit(1);
	}
}
