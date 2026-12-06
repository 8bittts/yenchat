// Read the test declarations of one Swift source file without compiling it:
// Swift Testing `@Test` functions and XCTest `test*` methods, each with the
// identifier `xcodebuild` reports for it (`Suite/Inner/name(label:)`).
// The result is source-inspected; the executed truth comes from a result bundle.

export interface DeclaredTest {
	framework: "swift-testing" | "xctest";
	/** Enclosing type path, `/`-joined; empty for a free function. */
	suite: string;
	/** `name(label:)`, the form `xcodebuild` prints. */
	test: string;
	/** Whether `@Test(arguments:)` makes it parameterized. */
	parameterized: boolean;
}

/** The index after a string literal that starts at `start`. */
function stringEnd(src: string, start: number): number {
	let i = start;
	while (src[i] === "#") i++;
	const hashes = "#".repeat(i - start);
	const multi = src.startsWith('"""', i);
	const close = (multi ? '"""' : '"') + hashes;
	const interp = `\\${hashes}(`;
	i += multi ? 3 : 1;
	while (i < src.length) {
		if (src.startsWith(close, i)) return i + close.length;
		if (src.startsWith(interp, i)) i = balancedEnd(src, i + interp.length - 1);
		else if (src[i] === "\\" && hashes === "") i += 2;
		else if (!multi && src[i] === "\n") return i;
		else i++;
	}
	return i;
}

/** The index after a nested block comment that starts at `start`. */
function blockCommentEnd(src: string, start: number): number {
	let depth = 0;
	let i = start;
	while (i < src.length) {
		if (src.startsWith("/*", i)) depth++;
		else if (src.startsWith("*/", i)) depth--;
		else {
			i++;
			continue;
		}
		i += 2;
		if (depth === 0) return i;
	}
	return i;
}

function isStringStart(src: string, i: number): boolean {
	return src[i] === '"' || (src[i] === "#" && /^#+"/.test(src.slice(i, i + 8)));
}

/** The index after a comment or string at `i`, or `i` when there is none. */
function triviaEnd(src: string, i: number): number {
	if (src.startsWith("//", i)) {
		const end = src.indexOf("\n", i);
		return end < 0 ? src.length : end;
	}
	if (src.startsWith("/*", i)) return blockCommentEnd(src, i);
	if (isStringStart(src, i)) return stringEnd(src, i);
	return i;
}

/** The index after the `)` that matches the `(` at `open`. */
function balancedEnd(src: string, open: number): number {
	let depth = 0;
	let i = open;
	while (i < src.length) {
		const next = triviaEnd(src, i);
		if (next !== i) {
			i = next;
			continue;
		}
		if (src[i] === "(") depth++;
		if (src[i] === ")" && --depth === 0) return i + 1;
		i++;
	}
	return i;
}

/** The source with comments removed and every string literal replaced by `""`. */
export function stripSwift(src: string): string {
	let out = "";
	let i = 0;
	while (i < src.length) {
		const next = triviaEnd(src, i);
		if (next === i) {
			out += src[i];
			i++;
			continue;
		}
		out += isStringStart(src, i) ? '""' : " ";
		i = next;
	}
	return out;
}

/** External labels of a parameter list (without its parentheses): `_ x: T, y: U` -> `_:y:`. */
export function externalLabels(params: string): string {
	const parts: string[] = [];
	let depth = 0;
	let current = "";
	for (const ch of params) {
		if ("([<{".includes(ch)) depth++;
		if (")]>}".includes(ch)) depth--;
		if (ch === "," && depth === 0) {
			parts.push(current);
			current = "";
		} else current += ch;
	}
	if (current.trim()) parts.push(current);
	return parts
		.map((part) => `${part.split(":")[0]?.trim().split(/\s+/)[0] ?? ""}:`)
		.join("");
}

interface Scope {
	name: string | null;
	xctest: boolean;
}

const TYPE_DECL =
	/^(class|struct|enum|actor|extension)\s+([A-Za-z_][A-Za-z0-9_.]*)([^{]*)\{/;
const NOT_TYPE_AFTER_CLASS = /^class\s+(func|var|let|subscript|init)\b/;
// XCTest runs instance methods only; `class func` and `static func` are not tests.
const TYPE_LEVEL =
	/\b(?:class|static)\s+(?:(?:private|fileprivate|internal|public|open|final|override|nonisolated|@[A-Za-z]+)\s+)*$/;
const FUNC_DECL = /^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(<[^>]*>)?\s*\(/;

/** One pass over stripped source; `pos` only moves forward. */
class DeclarationScanner {
	readonly out: DeclaredTest[] = [];
	private readonly scopes: Scope[] = [];
	private pendingType: Scope | null = null;
	private pendingTest: { parameterized: boolean } | null = null;
	private pos = 0;

	constructor(
		private readonly src: string,
		private readonly xctestTypes: Set<string>,
	) {}

	run(): DeclaredTest[] {
		while (this.pos < this.src.length) {
			if (this.atWordStart() && this.declaration()) continue;
			this.brace(this.src[this.pos]);
			this.pos++;
		}
		return this.out;
	}

	private atWordStart(): boolean {
		return this.pos === 0 || !/[A-Za-z0-9_]/.test(this.src[this.pos - 1] ?? "");
	}

	private declaration(): boolean {
		const rest = this.src.slice(this.pos, this.pos + 400);
		return (
			this.testAttribute(rest) || this.typeDecl(rest) || this.funcDecl(rest)
		);
	}

	private suitePath(): string {
		return this.scopes
			.filter((s) => s.name !== null)
			.flatMap((s) => String(s.name).split("."))
			.join("/");
	}

	private brace(ch: string | undefined): void {
		if (ch === "{") {
			this.scopes.push(this.pendingType ?? { name: null, xctest: false });
			this.pendingType = null;
		} else if (ch === "}") this.scopes.pop();
	}

	private testAttribute(rest: string): boolean {
		if (!/^@Test\b/.test(rest)) return false;
		this.pos += 5;
		while (this.src[this.pos] === " " || this.src[this.pos] === "\t")
			this.pos++;
		let parameterized = false;
		if (this.src[this.pos] === "(") {
			const end = balancedEnd(this.src, this.pos);
			parameterized = /\barguments\s*:/.test(this.src.slice(this.pos, end));
			this.pos = end;
		}
		this.pendingTest = { parameterized };
		return true;
	}

	private typeDecl(rest: string): boolean {
		if (NOT_TYPE_AFTER_CLASS.test(rest)) return false;
		const type = TYPE_DECL.exec(rest);
		if (!type) return false;
		const [, kind, name = "", header = ""] = type;
		const supers = (header.split(":")[1] ?? "").split(/[,\s]+/);
		const xctest =
			kind === "class" && supers.some((s) => this.xctestTypes.has(s));
		if (xctest) this.xctestTypes.add(name);
		const inherited =
			kind === "extension" &&
			this.scopes.length === 0 &&
			this.xctestTypes.has(name);
		this.pendingType = { name, xctest: xctest || inherited };
		this.pos += type[0].length - 1;
		return true;
	}

	private funcDecl(rest: string): boolean {
		const fn = FUNC_DECL.exec(rest);
		if (!fn) return false;
		const open = this.pos + fn[0].length - 1;
		const close = balancedEnd(this.src, open);
		const name = fn[1] ?? "";
		const labels = externalLabels(this.src.slice(open + 1, close - 1));
		if (this.pendingTest) {
			this.out.push({
				framework: "swift-testing",
				suite: this.suitePath(),
				test: `${name}(${labels})`,
				parameterized: this.pendingTest.parameterized,
			});
		} else if (this.isXCTestMethod(name, labels)) {
			this.out.push({
				framework: "xctest",
				suite: this.suitePath(),
				test: `${name}()`,
				parameterized: false,
			});
		}
		this.pendingTest = null;
		this.pos = close;
		return true;
	}

	private isXCTestMethod(name: string, labels: string): boolean {
		const owner = this.scopes[this.scopes.length - 1];
		if (!owner || owner.name === null || !owner.xctest) return false;
		if (!/^test/.test(name) || labels !== "") return false;
		return !TYPE_LEVEL.test(
			this.src.slice(Math.max(0, this.pos - 80), this.pos),
		);
	}
}

/**
 * Every test a Swift source declares, in source order. `xctestBases` names
 * XCTestCase subclasses declared in other files of the same target; the
 * set grows with each subclass this file declares.
 */
export function declaredTests(
	source: string,
	xctestBases: Set<string> = new Set(),
): DeclaredTest[] {
	xctestBases.add("XCTestCase");
	return new DeclarationScanner(stripSwift(source), xctestBases).run();
}
