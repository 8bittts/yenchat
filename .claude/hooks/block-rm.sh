#!/bin/bash
# Pre-tool hook: deny a recursive forced rm, unless every path is a build cache or a temporary folder.
# It reads text, not effect: a script file's contents are not read, and an unknown variable counts as unsafe.

if jq -r '.tool_input.command // empty' | perl -0777 -ne '
  my $shell = qr{(?<![\w.-])(?:(?:ba|z|da|k)?sh|ssh|eval|trap)\b};
  my $allowed = qr{
    (?:^|/)(?:DerivedData|\.?zig-cache|zig-out|\.(?:yen-)?zig-global-cache|node_modules/\.cache|\.next)(?:/|$)
    | ^(?:/private)?(?:/var)?/tmp/[^/]
    | ^(?:/private)?/var/folders/[^/]
  }x;
  s/\\\n/ /g;
  s/\$\(mktemp\b[^()]*\)|`mktemp\b[^`]*`/\/tmp\/mktemp/g;

  # A heredoc body is data, unless a shell reads it or it holds a command substitution.
  s{^([^\n]*(?<!<)<<(?!<)-?[ \t]*(["\x27\\]?)([\w-]+)[^\n]*)\n(.*?)^[ \t]*\3[ \t]*$}{
    my ($line, $quote, $body) = ($1, $2, $4);
    $line =~ $shell || (!$quote && $body =~ /\$\(|`/) ? "$line\n$body" : $line;
  }gmse;

  # A quoted phrase is data too, unless a shell runs it, it holds a substitution, or an rm starts a command in it.
  my ($text, $whole) = ("", 1);
  while (/\G(?:(\\.)|((?:^|(?<=[\s;|&(]))\#[^\n]*)|\x27([^\x27]*)\x27|("(?:[^"\\]|\\.)*")|([^\\\x27"\#]+|\#)|(.))/gs) {
    my ($escaped, $comment, $single, $double, $plain, $stray) = ($1, $2, $3, $4, $5, $6);
    next if defined $comment;
    $whole = 0 if defined $stray;
    if (defined $escaped || defined $plain) { $text .= $escaped // $plain; next; }
    my $phrase = $single // substr($double // "", 1, -1);
    my ($segment) = $text =~ /([^;|&\n]*)$/;
    if ($phrase !~ /\s/) { $text .= $phrase; }
    elsif ($segment =~ $shell || (defined $double && $phrase =~ /\$\(|`/) || $phrase =~ /[;|&\n][ \t]*(?:command[ \t]+)?(?:\/bin\/)?rm\b/) { $text .= "\n$phrase\n"; }
    else { $text .= "?phrase?"; }
  }
  $text = $_ unless $whole;
  $text =~ s/\d*[<>]+&?[ \t]*[^\s;|&]+//g;

  # A variable counts only when every assignment in the command gives it one value, and one stands as a statement.
  my (%value, %unsure, %set);
  while ($text =~ /(?<![\w\$-])(\w+)(\+?)=([^\s;|&]*)/g) {
    $unsure{$1} = 1 if $2 || (exists $value{$1} && $value{$1} ne $3);
    $value{$1} = $3;
  }
  $unsure{$1} = 1 while $text =~ /\b(?:for|read(?:[ \t]+-\w+)*)[ \t]+(\w+)/g;
  while ($text =~ /(?:^|[;&\n({]|\b(?:do|then))[ \t]*(?:(?:export|local|readonly)[ \t]+)?((?:\w+=[^\s;|&]*[ \t]*)+)(?=[;&\n]|\z)/g) {
    my $list = $1;
    $set{$1} = 1 while $list =~ /(\w+)=/g;
  }
  my %known = (TMPDIR => "/tmp", map { $_ => $value{$_} } grep { !$unsure{$_} } keys %set);
  my $resolve = sub {
    my $path = shift;
    for (1 .. 5) { $path =~ s/(\$(?:\{(\w+)(?::\?[^}]*)?\}|(\w+)))/$known{$2 \/\/ $3} \/\/ $1/ge; }
    $path =~ tr/"\x27()`//d;
    return $path;
  };

  while ($text =~ /(?<![\w.-])rm((?:[ \t][^;|&\n]*)?)/g) {
    my ($recursive, $forced, @paths);
    for my $word (map { $resolve->($_) } split " ", $1) {
      if ($word =~ /^--?\w/) {
        $recursive ||= $word =~ /^(?:--recursive$|-\w*[rR])/;
        $forced ||= $word =~ /^(?:--force$|-\w*f)/;
      } elsif ($word =~ /[^-]/) {
        push @paths, $word;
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
    permissionDecisionReason: "rm -rf blocked. Use trash for general cleanup. Build caches (DerivedData, zig-cache, .next) and temporary folders are allowed; write the path out, or set its variable in the same command."
  }
}'
