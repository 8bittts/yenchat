#!/bin/bash
# Pre-tool hook: keep the names of the engine and the file browser out of release text (_docs/10-gtm.md).
# The homepage, the terms and llms.txt credit Ghostty by name, so they are not guarded.

INPUT=$(cat)
case "$(jq -r '.tool_input.file_path // empty' <<<"$INPUT")" in
  */public/stable/* | */lib/release-notes/release-notes-copy.ts) ;;
  *) exit 0 ;;
esac

if jq -r '.tool_input | (.new_string // ""), (.content // "")' <<<"$INPUT" |
  grep -qiE '\b(ghostty|yazi)\b'; then
  jq -n '{
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "Release text must not name Ghostty or Yazi. Write \"terminal engine\" or \"file browser\" instead."
    }
  }'
fi
exit 0
