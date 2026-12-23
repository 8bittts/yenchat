interface Release {
	version: string;
	url: string;
	sha256: string;
}

export function publishedRows(proof: {
	gates: { version: string; image_sha256: string };
	staged: Release;
	live: Release;
	stagedFeed: string;
	feed: string;
	links: string;
	exit: number | null;
}): string[] {
	const { gates, staged, live } = proof;
	if (
		!/^[a-f0-9]{64}$/.test(gates.image_sha256) ||
		gates.image_sha256 !== staged.sha256 ||
		gates.version !== staged.version
	)
		throw new Error("The staged release differs from the reviewed image");
	if (
		live.version !== staged.version ||
		live.url !== staged.url ||
		live.sha256 !== staged.sha256 ||
		!proof.stagedFeed ||
		proof.feed !== proof.stagedFeed
	)
		throw new Error(
			"The live download or appcast differs from the staged release",
		);
	if (
		proof.exit !== 0 ||
		!proof.links
			.split("\n")
			.includes(
				"RECEIPT gate=06-verify-download-links ran=2 skipped=0 declared=2 result=PASS",
			)
	)
		throw new Error("The download link checks did not both pass");
	return ["EPV-signing-notarization", "EPV-download-route"];
}
