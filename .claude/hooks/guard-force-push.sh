#!/bin/bash
# Pre-tool hook: deny a forced git push, by flag or by a + refspec.
# It reads text, not meaning: a push inside a quoted string or a heredoc counts too.

if jq -r '.tool_input.command // empty' | perl -0777 -ne '
  s/\\\n/ /g;
  s/\d*>&\d+//g;
  my $word = qr{(?:"[^"]*"|\x27[^\x27]*\x27|[^\s;|&"\x27])+};
  my $option = qr{-[Cc][ \t]+$word|--(?:git-dir|work-tree|namespace|config-env)[ \t]+$word|-$word};
  while (/(?<![\w.-])git(?:[ \t]+$option)*[ \t]+push(?![\w-])([^;|&\n]*)/g) {
    for (split " ", $1) {
      tr/"\x27//d;
      exit 1 if /^(?:-[a-zA-Z]*f[a-zA-Z]*$|--force|\+.)/;
    }
  }
'; then
  exit 0
fi

jq -n '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "Force push is blocked. Use regular push only."
  }
}'
