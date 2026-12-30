import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";
import { extractFunctions } from "./host-surface";

export function assertCopy(root: string) {
	assert(lstatSync(root).isDirectory(), "Linked or invalid VT source root");
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		const path = join(root, entry.name);
		if (entry.isDirectory()) assertCopy(path);
		else
			assert(
				entry.isFile(),
				`VT source contains a link or special file: ${entry.name}`,
			);
	}
}

export function verifyInput(path: string, expected: string) {
	assert(lstatSync(path).isFile(), "Expected a regular VT input");
	assert.equal(
		sha256(readFileSync(path)),
		expected,
		`VT input changed: ${path}`,
	);
}

export function fixtureDigest(
	inputs: ReadonlyArray<{ name: string; input: string }>,
) {
	const rows = inputs.map(
		({ name, input }) => `${name.replace("/", "-")} ${input}\n`,
	);
	return sha256(rows.sort().join(""));
}

function inventory(root: string) {
	assertCopy(root);
	const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter(
		(name) => lstatSync(join(root, name)).isFile(),
	);
	assert(files.length > 0, "Empty VT input directory");
	return files;
}

export function frameworkFiles(root: string) {
	return fileHashes(root, inventory(root));
}

export function paneFiles(root: string) {
	const files = ["Package.swift"];
	for (const part of ["Sources", "Tests", "Debug"]) {
		files.push(...inventory(join(root, part)).map((name) => join(part, name)));
	}
	return fileHashes(root, files);
}

export function fileHashes(root: string, files: string[]) {
	return Object.fromEntries(
		files.sort().map((name) => {
			const path = join(root, name);
			assert(lstatSync(path).isFile(), `Expected regular input: ${name}`);
			return [name, sha256(readFileSync(path))];
		}),
	);
}

/** The digest of the library's headers: each path below `ghostty` and the digest of its bytes. */
export function headerDigest(base: string) {
	const hash = createHash("sha256");
	const paths = inventory(join(base, "ghostty")).map((n) => `ghostty/${n}`);
	for (const path of paths.sort())
		hash
			.update(`${path}\0`)
			.update(Buffer.from(sha256(readFileSync(join(base, path))), "hex"));
	return hash.digest("hex");
}

export function headerFunctions(base: string) {
	const names = new Set<string>();
	for (const file of inventory(join(base, "ghostty"))) {
		if (!file.endsWith(".h")) continue;
		const text = readFileSync(join(base, "ghostty", file), "utf8");
		for (const item of extractFunctions(text, "vt-function", file, true))
			names.add(item.name);
	}
	assert(names.size > 0, "No public functions in the released headers");
	return [...names].sort();
}
