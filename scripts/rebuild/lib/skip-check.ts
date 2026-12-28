// A preload for bun test. With the name filter "would skip: " only the tests that
// this Mac would skip run, each as a failure with its name.
import { describe, test } from "bun:test";

function refuse(name: unknown) {
	test(`would skip: ${name}`, () => {
		throw new Error("This Mac does not run this test");
	});
}
const skipped = Object.assign(refuse, { each: () => refuse });

for (const run of [test, describe as unknown as typeof test]) {
	const { skipIf, if: runIf } = run;
	const replace = (key: string, value: unknown) =>
		Object.defineProperty(run, key, { value });
	replace("skipIf", (skip: unknown) =>
		skip ? skipped : skipIf.call(run, false),
	);
	replace("if", (runs: unknown) => (runs ? runIf.call(run, true) : skipped));
	replace("skip", skipped);
	replace("todo", skipped);
}
console.log("Looked for skips in", Bun.main);
