// The supervisor half of tests/279: it runs the child under
// superviseCleanup with executors that append each step to `order` and throw
// for the step named in `fail`, then exits with the supervisor's code.
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
	CLEANUP_ORDER,
	type CleanupStep,
	superviseCleanup,
} from "../../scripts/rebuild/lib/capture-cleanup";

const [dir, mode] = process.argv.slice(2) as [string, string];
const fail = existsSync(join(dir, "fail"))
	? readFileSync(join(dir, "fail"), "utf8").trim()
	: "";
const executors = Object.fromEntries(
	CLEANUP_ORDER.map((step) => [
		step,
		() => {
			appendFileSync(join(dir, "order"), `${step}\n`);
			if (step === fail) throw new Error(`${step} failed on purpose`);
		},
	]),
) as Record<CleanupStep, () => void>;
const code = await superviseCleanup({
	argv: [
		"bun",
		join(import.meta.dir, "capture-cleanup-child.ts"),
		join(dir, "plan.json"),
		dir,
		mode ?? "wait",
	],
	plan: join(dir, "plan.json"),
	executors,
	log: (line) => appendFileSync(join(dir, "log"), `${line}\n`),
});
process.exit(code);
