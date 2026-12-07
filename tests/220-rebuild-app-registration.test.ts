// Each rebuild script that builds the app removes the LaunchServices records
// under its own folder on every exit path and fails when one stays
// (`_docs/16-rebuild.md` → Clean-root builds and maps, Acceptance budgets).
// The real lsregister never runs here: each script's build seam takes a fake
// build and a fake cleanup.
import { describe, expect, test } from "bun:test";

type Unregister = (dir: string) => string[];
type Seam = (
	dir: string,
	steps: () => unknown,
	unregister: Unregister,
) => { value: unknown; field: string };

interface Script {
	file: string;
	seam: (mod: Record<string, unknown>) => Seam;
}

const call = (mod: Record<string, unknown>, name: string) => {
	const fn = mod[name];
	if (typeof fn !== "function")
		throw new Error(`the script exports no ${name} build seam`);
	return fn as (...args: unknown[]) => { value: unknown; field: string };
};

const SCRIPTS: Script[] = [
	{
		file: "24-clean-root",
		seam: (mod) => (dir, steps, unregister) =>
			call(mod, "buildInRoot")(
				{ layout: { root: dir } },
				false,
				steps,
				unregister,
			),
	},
	{
		file: "27-offline-rebuild",
		seam: (mod) => (dir, steps, unregister) =>
			call(mod, "buildOffline")(
				dir,
				`${dir}/deny-network.sb`,
				{},
				"0.0.0",
				steps,
				unregister,
			),
	},
	{
		file: "82-budget-build",
		seam: (mod) => (dir, steps, unregister) =>
			call(mod, "measure")({ root: dir }, true, 0, steps, unregister),
	},
];

const DIR = "/Users/dev/scratch/build-root";
const APPS = [`${DIR}/out/YEN.app`, `${DIR}/out/YEN.app/Updater.app`];

/** A cleanup that records each call after the build's own events. */
function recorder(result: () => string[]) {
	const events: string[] = [];
	const unregister: Unregister = (dir) => {
		events.push(`unregister ${dir}`);
		return result();
	};
	return { events, unregister };
}

async function seamOf(script: Script): Promise<Seam> {
	const mod = (await import(`../scripts/rebuild/${script.file}`)) as Record<
		string,
		unknown
	>;
	return script.seam(mod);
}

for (const script of SCRIPTS) {
	describe(`${script.file} unregisters its app products`, () => {
		test("after a successful build, with the count in the receipt field", async () => {
			const seam = await seamOf(script);
			const { events, unregister } = recorder(() => APPS);
			const out = seam(
				DIR,
				() => {
					events.push("build");
					return "built";
				},
				unregister,
			);
			expect(events).toEqual(["build", `unregister ${DIR}`]);
			expect(out.value).toBe("built");
			expect(out.field).toBe("unregistered=2 remaining=0");
		});

		test("after a failed build, keeping the build's error", async () => {
			const seam = await seamOf(script);
			const { events, unregister } = recorder(() => APPS);
			expect(() =>
				seam(
					DIR,
					() => {
						events.push("build");
						throw new Error("app-build: exited 65; see app-build.log");
					},
					unregister,
				),
			).toThrow("app-build: exited 65");
			expect(events).toEqual(["build", `unregister ${DIR}`]);
		});

		test("after a thrown error that is not a build failure", async () => {
			const seam = await seamOf(script);
			const { events, unregister } = recorder(() => []);
			expect(() =>
				seam(
					DIR,
					() => {
						events.push("build");
						throw new TypeError("cannot read properties of undefined");
					},
					unregister,
				),
			).toThrow(TypeError);
			expect(events).toEqual(["build", `unregister ${DIR}`]);
		});

		test("fails naming the path when a record stays", async () => {
			const seam = await seamOf(script);
			const stays = () => {
				throw new Error(
					`still registered with LaunchServices: ${DIR}/out/YEN.app`,
				);
			};
			expect(() => seam(DIR, () => "built", stays)).toThrow(
				`${DIR}/out/YEN.app`,
			);
			let message = "";
			try {
				seam(
					DIR,
					() => {
						throw new Error("zig build exited 1");
					},
					stays,
				);
			} catch (error) {
				message = (error as Error).message;
			}
			expect(message).toContain("zig build exited 1");
			expect(message).toContain(`${DIR}/out/YEN.app`);
		});
	});
}
