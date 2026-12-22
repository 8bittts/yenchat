#!/bin/bash
# Pre-tool hook: deny signing with codesign --deep, because nested code must be signed bottom-up.
# A verification or a display may use --deep.

if jq -r '.tool_input.command // empty' | perl -0777 -ne '
  s/\\\n/ /g;
  while (/(?<![\w.-])codesign([ \t][^;|&\n]*)/g) {
    my ($deep, $signs, $reads);
    for (split " ", $1) {
      tr/"\x27()`//d;
      $deep ||= $_ eq "--deep";
      $signs ||= /^(?:--sign(?:=|$)|--remove-signature$|-[a-zA-Z]*s)/;
      $reads ||= /^(?:--verify|--display|-[a-zA-Z]*[vd])/;
    }
    exit 1 if $deep && ($signs || !$reads);
  }
'; then
  exit 0
fi

jq -n '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "codesign --deep is forbidden. Sign nested frameworks bottom-up instead."
  }
}'
