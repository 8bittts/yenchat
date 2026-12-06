// A small Swift lexer for the engine-surface extraction (`_docs/16-rebuild.md`).
// It blanks comments and string contents out of the code, so a symbol named
// only in a comment or a string is not a call, and it returns each string
// literal with its line, so a binding action or config key named in a string
// can be found. Interpolations (`\(...)`) are lexed as code.

export interface Literal {
	line: number;
	text: string;
}

export interface Lexed {
	/** The source with comments and string contents replaced by spaces; newlines kept. */
	code: string;
	literals: Literal[];
}

interface StringMode {
	kind: "string";
	quotes: number;
	hashes: number;
	start: number;
	line: number;
	text: string[];
}

interface CodeMode {
	kind: "code";
	depth: number;
}

type Mode = StringMode | CodeMode;

class Lexer {
	readonly src: string;
	readonly out: string[];
	readonly literals: Literal[] = [];
	readonly stack: Mode[] = [{ kind: "code", depth: 0 }];
	i = 0;
	line = 1;

	constructor(src: string) {
		this.src = src;
		this.out = src.split("");
	}

	blank(from: number, to: number): void {
		for (let k = from; k < to; k++) {
			if (this.out[k] !== "\n") this.out[k] = " ";
		}
	}

	advance(n: number): void {
		for (let k = 0; k < n; k++) {
			if (this.src[this.i + k] === "\n") this.line++;
		}
		this.i += n;
	}

	top(): Mode {
		return this.stack[this.stack.length - 1] as Mode;
	}

	run(): Lexed {
		while (this.i < this.src.length) {
			const mode = this.top();
			if (mode.kind === "code") this.stepCode(mode);
			else this.stepString(mode);
		}
		return { code: this.out.join(""), literals: this.literals };
	}

	stepCode(mode: CodeMode): void {
		const rest = this.src.slice(this.i, this.i + 3);
		const ch = this.src[this.i];
		if (rest.startsWith("//")) {
			this.lineComment();
			return;
		}
		if (rest.startsWith("/*")) {
			this.blockComment();
			return;
		}
		if (ch === "#" || ch === '"') {
			this.openString();
			return;
		}
		if (ch === "(") mode.depth++;
		if (ch === ")" && this.stack.length > 1 && mode.depth === 0) {
			this.stack.pop();
			this.advance(1);
			return;
		}
		if (ch === ")") mode.depth--;
		this.advance(1);
	}

	lineComment(): void {
		const end = this.src.indexOf("\n", this.i);
		const stop = end < 0 ? this.src.length : end;
		this.blank(this.i, stop);
		this.advance(stop - this.i);
	}

	blockComment(): void {
		const start = this.i;
		let depth = 0;
		while (this.i < this.src.length) {
			const two = this.src.slice(this.i, this.i + 2);
			if (two === "/*") depth++;
			if (two === "*/") depth--;
			this.advance(two === "/*" || two === "*/" ? 2 : 1);
			if (depth === 0) break;
		}
		this.blank(start, this.i);
	}

	openString(): void {
		let j = this.i;
		while (this.src[j] === "#") j++;
		const hashes = j - this.i;
		if (this.src[j] !== '"') {
			this.advance(Math.max(hashes, 1));
			return;
		}
		const quotes = this.src.startsWith('"""', j) ? 3 : 1;
		const start = j + quotes;
		this.stack.push({
			kind: "string",
			quotes,
			hashes,
			start,
			line: this.line,
			text: [],
		});
		this.advance(start - this.i);
	}

	closer(mode: StringMode): string {
		return '"'.repeat(mode.quotes) + "#".repeat(mode.hashes);
	}

	stepString(mode: StringMode): void {
		const ch = this.src[this.i];
		const esc = `\\${"#".repeat(mode.hashes)}`;
		if (this.src.startsWith(`${esc}(`, this.i)) {
			mode.text.push(this.src.slice(this.i, this.i + esc.length + 1));
			this.advance(esc.length + 1);
			this.stack.push({ kind: "code", depth: 0 });
			return;
		}
		if (this.src.startsWith(esc, this.i)) {
			mode.text.push(this.src.slice(this.i, this.i + esc.length + 1));
			this.blank(this.i, this.i + esc.length + 1);
			this.advance(esc.length + 1);
			return;
		}
		if (this.src.startsWith(this.closer(mode), this.i)) {
			this.literals.push({ line: mode.line, text: mode.text.join("") });
			this.stack.pop();
			this.advance(this.closer(mode).length);
			return;
		}
		mode.text.push(ch as string);
		this.blank(this.i, this.i + 1);
		this.advance(1);
	}
}

/** Lex one Swift source file. */
export function lexSwift(src: string): Lexed {
	return new Lexer(src).run();
}
