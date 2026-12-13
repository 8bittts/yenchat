// The facts digest of a runtime capture record: sha256 of the canonical JSON
// of every field but `facts_sha256` itself. The generator writes it and a test
// recomputes it, so a record edited by hand fails unless the editor also
// reproduces the generator's form and digest.

import { canonicalJson, sha256 } from "../../lib/rebuild-data";

type Json = Record<string, unknown>;

export function factsDigest(record: Json): string {
	const { facts_sha256: _ignored, ...facts } = record;
	return sha256(canonicalJson(facts));
}

export function withFactsDigest(record: Json): Json {
	return { ...record, facts_sha256: factsDigest(record) };
}
