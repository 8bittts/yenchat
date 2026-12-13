// Stands in for `osascript` in tests of `yen web`: it runs the JXA text the
// CLI passes against a fake Foundation bridge and writes the userInfo the CLI
// would post. It never starts the real osascript, so no test can post to a
// running app. A bridge call the fake does not know, a script error, no post
// or a second post ends the call with status 97 and writes `<posted>.miss`,
// which the test reads as a failure.
//
// Usage: bun jxa-post.ts <posted.json> -l JavaScript -e <script>
import { writeFileSync } from "node:fs";

const [posted, ...args] = process.argv.slice(2);
if (!posted) process.exit(96);

function miss(why: string): never {
	writeFileSync(`${posted}.miss`, `${why}\n`);
	process.exit(97);
}

if (
	args.length !== 4 ||
	args[0] !== "-l" ||
	args[1] !== "JavaScript" ||
	args[2] !== "-e"
) {
	miss(`unexpected osascript arguments: ${JSON.stringify(args)}`);
}
const script = args[3] as string;

/** An object whose unknown members throw instead of reading as undefined. */
function strict<T extends object>(name: string, value: T): T {
	return new Proxy(value, {
		get(target, key) {
			if (typeof key === "string" && !(key in target)) {
				throw new Error(`${name}.${key} is not part of the fake bridge`);
			}
			return Reflect.get(target, key);
		},
	});
}

type Post = { name: unknown; object: unknown; info: unknown; now: unknown };
const posts: Post[] = [];

const environment = strict("environment", {
	objectForKey: (key: string) => {
		const value = process.env[key];
		return value === undefined ? null : { js: value };
	},
});
const bridge = strict(
	"$",
	Object.assign((value: unknown) => ({ wrapped: value }), {
		NSProcessInfo: strict("NSProcessInfo", {
			processInfo: strict("processInfo", { environment }),
		}),
		NSDistributedNotificationCenter: strict("NSDistributedNotificationCenter", {
			defaultCenter: strict("defaultCenter", {
				postNotificationNameObjectUserInfoDeliverImmediately: (
					name: unknown,
					object: unknown,
					info: unknown,
					now: unknown,
				) => {
					posts.push({ name, object, info, now });
				},
			}),
		}),
	}),
);
const objc = strict("ObjC", {
	import: (framework: string) => {
		if (framework !== "Foundation")
			throw new Error(`ObjC.import(${framework})`);
	},
});

try {
	new Function("ObjC", "$", script)(objc, bridge);
} catch (error) {
	miss(`the script failed against the fake bridge: ${String(error)}`);
}
if (posts.length !== 1) miss(`the script posted ${posts.length} times`);

const [post] = posts as [Post];
const wrapped = post.info as { wrapped?: unknown } | null;
const info = wrapped?.wrapped;
if (!info || typeof info !== "object")
	miss("the post carried no wrapped userInfo");
const userInfo = info as Record<string, unknown>;

writeFileSync(
	posted,
	JSON.stringify({
		...userInfo,
		notification: post.name,
		object: post.object,
		deliver_immediately: post.now,
	}),
);
const responsePath = userInfo.response_path;
if (
	typeof responsePath === "string" &&
	responsePath.startsWith("/tmp/yen-web-command.")
) {
	writeFileSync(
		responsePath,
		process.env.YEN_TEST_REPLY ?? '{"accepted":true,"message":"ok"}',
	);
}
