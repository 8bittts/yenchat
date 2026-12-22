#!/bin/bash
# Pre-tool hook: deny a recursive forced rm, unless every path is a build cache or a temporary folder.
# It reads text, not meaning: an rm inside a quoted string or a heredoc counts too.

if jq -r '.tool_input.command // empty' | perl -0777 -ne '
  s/\\\n/ /g;
  s/\d*[<>]+&?[ \t]*[^\s;|&]+//g;
  my $allowed = qr{
    (?:^|/)(?:DerivedData|\.?zig-cache|zig-out|\.(?:yen-)?zig-global-cache|node_modules/\.cache|\.next)(?:/|$)
    | ^(?:/private)?(?:/var)?/tmp/[^/]
    | ^(?:/private)?/var/folders/[^/]
  }x;
  while (/(?<![\w.-])rm((?:[ \t][^;|&\n]*)?)/g) {
    my ($recursive, $forced, @paths);
    for (split " ", $1) {
      tr/"\x27()`//d;
      if (/^--?\w/) {
        $recursive ||= /^(?:--recursive$|-\w*[rR])/;
        $forced ||= /^(?:--force$|-\w*f)/;
      } elsif (/[^-]/) {
        push @paths, $_;
      }
    }
    next unless $recursive && $forced;
    exit 1 if !@paths || grep { !/$allowed/ || m{(?:^|/)\.\.(?:/|$)} } @paths;
  }
'; then
  exit 0
fi

jq -n '{
  hookSpecificOutput: {
    hookEventName: "PreToolUse",
    permissionDecision: "deny",
    permissionDecisionReason: "rm -rf blocked. Use trash for general cleanup. Build caches (DerivedData, zig-cache, .next, tmp) are allowed."
  }
}'
