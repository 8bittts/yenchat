export function isValidReleaseVersion(version: string): boolean {
	return /^(0|[1-9]\d*)\.\d{3}$/.test(version);
}

export function assertValidReleaseVersion(version: string): void {
	if (!isValidReleaseVersion(version)) {
		throw new Error(`Invalid release version: ${version}`);
	}
}

export function getVersionFilename(version: string): string {
	assertValidReleaseVersion(version);

	const [majorText = "0", trackText = "0"] = version.split(".");
	const major = Number.parseInt(majorText, 10);
	const track = Number.parseInt(trackText, 10);
	return String(major * 1000 + track).padStart(4, "0");
}
