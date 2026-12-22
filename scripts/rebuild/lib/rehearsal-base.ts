// The guest base of the update rehearsal (`_docs/16-rebuild.md` → Update
// rehearsal). It holds a certificate for `yen.chat`, and a person at its
// screen lets macOS trust that certificate's root, once. No script sets the
// trust or answers the prompt: the base only carries a file that raises it.

import { certificateScript, REHEARSAL_CA } from "./guest-rehearsal";

export const REHEARSAL_BASE = "yen-rh-base";

const TRUST_FILE = "Trust YEN rehearsal.command";

const TRUST_COMMAND = `#!/bin/zsh
echo "macOS asks to change the certificate trust of this guest."
echo "Give the guest's password, which is in the file named password in the home folder."
if security add-trusted-cert -r trustRoot -p ssl -k "$HOME/Library/Keychains/login.keychain-db" "${REHEARSAL_CA}/root.pem"; then
  echo "TRUSTED. Close this window."
else
  echo "NOT TRUSTED. Write down what you saw."
fi`;

const ROOT_KEY = `echo "root_key=$([ -e "${REHEARSAL_CA}/root.key" ] && echo present || echo absent)"`;

/** Make the certificate, delete the root's key, and put the file on the desktop. */
export function baseScript(): string {
	return `set -e
if ls "$HOME/Library/Preferences" 2> /dev/null | grep -q '^com\\.yenchat\\.'; then echo "yen_before=present"; exit 1; fi
echo "yen_before=absent"
mkdir "${REHEARSAL_CA}"
${certificateScript(REHEARSAL_CA)}mkdir -p "$HOME/Desktop"
cat > "$HOME/Desktop/${TRUST_FILE}" <<'YEN_TRUST'
${TRUST_COMMAND}
YEN_TRUST
chmod 755 "$HOME/Desktop/${TRUST_FILE}"
${ROOT_KEY}
echo "marker=rh-base"
`;
}

/** Whether macOS accepts the certificate for `yen.chat` by its own trust settings. */
export function baseCheckScript(): string {
	return `set -e
echo "trusted=$(security verify-cert -c "${REHEARSAL_CA}/cert.pem" -p ssl -s yen.chat > /dev/null 2>&1 && echo yes || echo no)"
${ROOT_KEY}
echo "marker=rh-base-check"
`;
}
