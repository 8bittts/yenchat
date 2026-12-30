// Lists what a forked child can call, from the compiler's own syntax tree of the C source.

import { spawnSync } from "node:child_process";

interface Node {
	kind?: string;
	name?: string;
	value?: string;
	opcode?: string;
	inner?: Node[];
	referencedDecl?: Node;
}

const inner = (node: Node) => node.inner ?? [];

function find(node: Node, wanted: (node: Node) => boolean): Node[] {
	return [
		...(wanted(node) ? [node] : []),
		...inner(node).flatMap((child) => find(child, wanted)),
	];
}

const plain = (node: Node): Node =>
	/^(ImplicitCast|Paren|CStyleCast)Expr$/.test(node.kind ?? "") &&
	node.inner?.[0]
		? plain(node.inner[0])
		: node;

/** The name of a called function. A call through a pointer can reach anything. */
function callee(call: Node): string {
	const target = plain(call.inner?.[0] ?? {});
	if (target.referencedDecl?.kind !== "FunctionDecl")
		throw new Error("The child calls through a pointer");
	return target.referencedDecl.name ?? "";
}

const callsIn = (node: Node) =>
	find(node, ({ kind }) => kind === "CallExpr").map(callee);

/** Whether the child takes a branch on the result of its fork, or undefined for another condition. */
function childTakes(condition: Node, result: string): boolean | undefined {
	const [left, right] = inner(condition).map(plain);
	if (left?.referencedDecl?.name !== result || right?.value !== "0")
		return undefined;
	return ["==", "<=", ">="].includes(condition.opcode ?? "");
}

/** The parts of one statement that the child can run. */
function reached(statement: Node, result: string): Node[] {
	const [condition, then, otherwise] = inner(statement);
	if (statement.kind !== "IfStmt" || !condition || !then) return [statement];
	const takes = childTakes(condition, result);
	if (takes === undefined) return [statement];
	const branch = takes ? then : otherwise;
	return branch ? [branch] : [];
}

const endsChild = (node: Node) => {
	const last = node.kind === "CompoundStmt" ? inner(node).at(-1) : node;
	return last?.kind === "CallExpr" && callee(last) === "_exit";
};

/** What the child runs in a function after the statement with the fork. */
function afterFork(body: Node, forks: (node: Node) => boolean): Node[] {
	const statements = inner(body);
	const start = statements.findIndex((each) => find(each, forks).length > 0);
	const fork = statements[start];
	if (fork?.kind === "ReturnStmt") return [];
	const result = fork?.kind === "DeclStmt" ? fork.inner?.[0]?.name : undefined;
	if (!result) throw new Error("The result of a fork has no name");
	const parts = statements.slice(start + 1).flatMap((s) => reached(s, result));
	const end = parts.findIndex(endsChild);
	return end < 0 ? parts : parts.slice(0, end + 1);
}

function functionBodies(source: string, flags: string[]): Map<string, Node> {
	const run = spawnSync(
		"/usr/bin/clang",
		[...flags, "-Xclang", "-ast-dump=json", "-fsyntax-only", "-x", "c", "-"],
		{ input: source, encoding: "utf8", maxBuffer: 2 ** 28 },
	);
	if (run.status !== 0) throw new Error(run.stderr);
	const bodies = new Map<string, Node>();
	for (const { kind, name, inner: parts } of inner(JSON.parse(run.stdout))) {
		const body = parts?.find((part) => part.kind === "CompoundStmt");
		if (kind === "FunctionDecl" && name && body) bodies.set(name, body);
	}
	return bodies;
}

/** Finds each call that forks. A function that forks returns in the child too, so its caller goes on there. */
function forkCalls(bodies: Map<string, Node>): (node: Node) => boolean {
	const forking = new Set(["fork", "vfork", "__fork"]);
	const forks = (node: Node) =>
		node.kind === "CallExpr" &&
		forking.has(plain(node.inner?.[0] ?? {}).referencedDecl?.name ?? "");
	for (let known = 0; known !== forking.size; ) {
		known = forking.size;
		for (const [name, body] of bodies)
			if (find(body, forks).length > 0) forking.add(name);
	}
	return forks;
}

/** All functions that a child of this source can call before it becomes another program, sorted. */
export function callsAfterFork(source: string, flags: string[]): string[] {
	const bodies = functionBodies(source, flags);
	const forks = forkCalls(bodies);
	const seen = new Set(
		[...bodies.values()]
			.filter((body) => find(body, forks).length > 0)
			.flatMap((body) => afterFork(body, forks).flatMap(callsIn)),
	);
	if (seen.size === 0) throw new Error("No call after a fork was found");
	// A set also visits what is added while it is walked.
	for (const name of seen)
		for (const call of callsIn(bodies.get(name) ?? {})) seen.add(call);
	return [...seen].filter((name) => !bodies.has(name)).sort();
}
