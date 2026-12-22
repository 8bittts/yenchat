// The proofs a committed record cites, and the offline check of each: a line
// of a source file, a field of a committed JSON record, or a command with the
// output it printed.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { appCommit } from "./exit-data";
import { gitShow } from "./host";

export type Proof =
	| {
			kind: "line";
			/** `app`: the repository at `app.commit`; `mirror`: the generated tree of 1.313; `checkout`: this tree. */
			root: "app" | "mirror" | "checkout";
			path: string;
			line: number;
			text: string;
	  }
	| { kind: "field"; path: string; keys: (string | number)[]; equals: unknown }
	| { kind: "command"; command: string; output: string };

export interface ProofContext {
	root: string;
	commit: string;
}

export function proofContext(root: string): ProofContext {
	return { root, commit: appCommit(root) };
}

function checkLine(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "line" }>,
): string | null {
	// No build makes 1.313's generated tree again, so its lines stand as quoted.
	if (proof.root === "mirror")
		return proof.text.trim() ? null : `${proof.path} is cited without a line`;
	const path = join(ctx.root, proof.path);
	if (proof.root === "checkout" && !existsSync(path))
		return `${proof.path} is missing`;
	const text =
		proof.root === "app"
			? gitShow(ctx.commit, proof.path)
			: readFileSync(path, "utf8");
	const line = text.split("\n")[proof.line - 1] ?? "";
	return line.includes(proof.text)
		? null
		: `${proof.path}:${proof.line} does not hold ${JSON.stringify(proof.text)}`;
}

function checkField(
	ctx: ProofContext,
	proof: Extract<Proof, { kind: "field" }>,
): string | null {
	const full = join(ctx.root, proof.path);
	if (!existsSync(full)) return `${proof.path} is missing`;
	let value: unknown = JSON.parse(readFileSync(full, "utf8"));
	for (const key of proof.keys)
		value = (value as Record<string | number, unknown> | undefined)?.[key];
	return JSON.stringify(value) === JSON.stringify(proof.equals)
		? null
		: `${proof.path} ${proof.keys.join(".")} is ${JSON.stringify(value)}, not ${JSON.stringify(proof.equals)}`;
}

/** One proof's problem, or null when it holds. */
export function checkProof(ctx: ProofContext, proof: Proof): string | null {
	switch (proof.kind) {
		case "line":
			return checkLine(ctx, proof);
		case "field":
			return checkField(ctx, proof);
		case "command":
			return proof.command.trim() && proof.output.trim()
				? null
				: "command proof without a command or its output";
		default:
			return `unknown proof kind ${JSON.stringify((proof as { kind: unknown }).kind)}`;
	}
}
