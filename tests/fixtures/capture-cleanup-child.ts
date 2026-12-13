// A stand-in for the capture harness under its supervisor (tests/279): it
// registers every cleanup step in the shared plan, says it is ready, then
// waits synchronously, as the harness does, until a signal ends it.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	CLEANUP_ORDER,
	CleanupRegistry,
} from "../../scripts/rebuild/lib/capture-cleanup";

const [plan, dir, mode] = process.argv.slice(2) as [string, string, string];
const registry = new CleanupRegistry(plan, {});
for (const step of CLEANUP_ORDER) registry.register(step, { dir, step });
if (mode === "exit") process.exit(3);
if (mode === "finish") {
	for (const step of CLEANUP_ORDER)
		registry.run(step, () => writeFileSync(join(dir, `child-${step}`), ""));
	process.exit(0);
}
writeFileSync(join(dir, "ready"), String(process.pid));
const end = Date.now() + 60000;
while (Date.now() < end) Bun.sleepSync(200);
