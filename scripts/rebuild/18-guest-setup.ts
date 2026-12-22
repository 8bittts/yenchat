// Disposable macOS guest login setup (`_docs/16-rebuild.md` → Log in without a
// person): prepares a Lima macOS guest so it logs in by itself.
//
// The guest-side script runs inside the guest through `limactl shell`, fed on
// standard input, so nothing is copied to the host. It writes the Setup
// Assistant keys, a caffeinate LaunchAgent and auto-login. It reads the
// guest's generated password file only inside the guest and never prints it.
// `--kickstart` instead re-runs Lima's boot daemon when `limactl start` timed
// out on the boot scripts. The SSH target is an argument and is never stored.
//
// Usage: bun scripts/rebuild/18-guest-setup.ts --ssh <user@host> [--instance yen-rebuild] [--kickstart]

import { argValue, run } from "./lib/host";

export const LIMACTL = "/opt/homebrew/bin/limactl";
export const DEFAULT_INSTANCE = "yen-rebuild";

/**
 * The instance name is pasted into the remote command line, so only a plain
 * Lima name passes: a space, `;` or quote would run as shell on the host.
 */
export function validInstanceName(name: string): boolean {
	return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name);
}

const SETUP_KEYS = [
	"DidSeeAccessibility",
	"DidSeeAppearanceSetup",
	"DidSeeCloudSetup",
	"DidSeePrivacy",
	"DidSeeScreenTime",
	"DidSeeSiriSetup",
	"DidSeeTouchIDSetup",
	"DidSeeActivationLock",
	"DidSeeTermsOfAddress",
	"DidSeeIntelligence",
	"DidSeeApplePaySetup",
	"DidSeeSyncSetup",
	"DidSeeSyncSetup2",
	"DidSeeTrueTonePrivacy",
	"DidSeeLockdownMode",
	"DidSeeWallpaper",
	"SkipFirstLoginOptimization",
];

/** Validates sudo from the password file without printing the password. */
export const SUDO_FROM_FILE = `p=$(cat "$HOME/password"); printf '%s\\n' "$p" | sudo -S -p '' -v; unset p`;

// The kcpassword encoding: the password, zero-padded to a multiple of 12
// bytes, XORed with loginwindow's fixed 11-byte key.
const KCPASSWORD_PERL = `perl -e 'open(F,"<",$ENV{HOME}."/password") or die; my $p=<F>; chomp $p; my @k=(0x7D,0x89,0x52,0x23,0xD2,0xBC,0xDD,0xEA,0xA3,0xB9,0x1F); $p.="\\0" x (12-(length($p)%12)); my $o=""; for my $i (0..length($p)-1){ $o.=chr(ord(substr($p,$i,1)) ^ $k[$i % 11]); } binmode STDOUT; print $o;'`;

const CAFFEINATE_AGENT = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>yen.rebuild.caffeinate</string><key>ProgramArguments</key><array><string>/usr/bin/caffeinate</string><string>-dimsu</string></array><key>RunAtLoad</key><true/><key>KeepAlive</key><true/></dict></plist>`;

/** The script that runs inside the guest to turn on auto-login. */
export function setupScript(): string {
	return `set +x
set -e
for k in ${SETUP_KEYS.join(" ")}; do defaults write com.apple.SetupAssistant "$k" -bool true; done
defaults write com.apple.SetupAssistant LastSeenCloudProductVersion "$(sw_vers -productVersion)"
defaults write com.apple.SetupAssistant LastSeenBuddyBuildVersion "$(sw_vers -buildVersion)"
mkdir -p "$HOME/Library/LaunchAgents"
cat > "$HOME/Library/LaunchAgents/yen.rebuild.caffeinate.plist" <<'PLIST'
${CAFFEINATE_AGENT}
PLIST
${SUDO_FROM_FILE}
${KCPASSWORD_PERL} | sudo tee /etc/kcpassword > /dev/null
sudo chown root:wheel /etc/kcpassword
sudo chmod 600 /etc/kcpassword
sudo defaults write /Library/Preferences/com.apple.loginwindow autoLoginUser "$(id -un)"
sudo -k
echo "setup_keys=$(defaults read com.apple.SetupAssistant | grep -c DidSee)"
echo "agent_ok=$(plutil -lint "$HOME/Library/LaunchAgents/yen.rebuild.caffeinate.plist" | grep -c OK)"
echo "kcpassword_bytes=$(stat -f %z /etc/kcpassword)"
echo "auto_login_user_set=$(defaults read /Library/Preferences/com.apple.loginwindow autoLoginUser > /dev/null 2>&1 && echo yes || echo no)"
`;
}

/** The script that re-runs Lima's boot daemon inside the guest. */
export function kickstartScript(): string {
	return `set +x
set -e
${SUDO_FROM_FILE}
sudo launchctl kickstart -k system/io.lima-vm.lima-macos-init
sudo -k
echo "kickstart=ok"
`;
}

function main(): void {
	const target = argValue("--ssh");
	if (!target || target.startsWith("-")) {
		console.error(
			"FAIL|guest-setup|--ssh <user@host> is required and must not start with -",
		);
		process.exit(1);
	}
	const instance = argValue("--instance") ?? DEFAULT_INSTANCE;
	if (!validInstanceName(instance)) {
		console.error(
			"FAIL|guest-setup|--instance must match ^[A-Za-z0-9][A-Za-z0-9_-]*$",
		);
		process.exit(1);
	}
	const kickstart = process.argv.includes("--kickstart");
	const script = kickstart ? kickstartScript() : setupScript();
	const result = run(
		"ssh",
		[
			"-o",
			"BatchMode=yes",
			target,
			`${LIMACTL} shell --workdir / ${instance} sh -s`,
		],
		{ input: script },
	);
	process.stdout.write(result.stdout);
	const mode = kickstart ? "kickstart" : "setup";
	if (result.status !== 0) {
		console.error(result.stderr);
		console.error(`FAIL|guest-setup|mode=${mode} exit=${result.status}`);
		process.exit(1);
	}
	console.log(`RAN|guest-setup|mode=${mode} instance=${instance}`);
}

if (import.meta.main) main();
