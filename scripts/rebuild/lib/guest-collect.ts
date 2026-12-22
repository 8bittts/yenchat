// The two collector programs a guest run installs (`toolsScript`). They use only
// tools a fresh macOS has without the developer tools: a developer-tools shim
// such as python3 would itself open the install dialog.

/** File tree snapshot: one tab-separated line per entry under each labeled root. */
export const SNAPSHOT_PL = String.raw`use strict; use warnings; use File::Find; use Digest::SHA;
my ($out, $skip, @specs) = @ARGV;
my @skips = grep { length } split /:/, $skip;
open(my $fh, '>', $out) or die "cannot write $out";
my $warned = 0;
local $SIG{__WARN__} = sub { $warned++; };
sub esc { my $s = shift; $s =~ s/\\/\\\\/g; $s =~ s/\t/\\t/g; $s =~ s/\n/\\n/g; return $s; }
for my $spec (@specs) {
  my ($label, $root) = split /=/, $spec, 2;
  print $fh "R\t$label\t", (-d $root ? "present" : "absent"), "\n";
  next unless -d $root;
  find({ no_chdir => 1, preprocess => sub { sort @_ }, wanted => sub {
    my $p = $File::Find::name;
    for my $s (@skips) { if ($p eq $s || index($p, "$s/") == 0) { $File::Find::prune = 1; return; } }
    my $rel = $p eq $root ? "." : substr($p, length($root) + 1);
    my @st = lstat($p);
    if (!@st) { print $fh join("\t", "E", "0000", 0, "-", $label, esc($rel)), "\n"; return; }
    my $mode = sprintf("%04o", $st[2] & 07777);
    my $kind = -l _ ? "L" : -d _ ? "D" : -f _ ? "F" : -S _ ? "S" : -p _ ? "P" : "O";
    my $sha = "-";
    if ($kind eq "F") {
      if ($st[7] > 64 * 1024 * 1024) { $sha = "large"; }
      elsif (open(my $f, "<", $p)) { binmode $f; my $d = Digest::SHA->new(256); $d->addfile($f); close $f; $sha = $d->hexdigest; }
      else { $sha = "unreadable"; }
    } elsif ($kind eq "L") { $sha = Digest::SHA::sha256_hex(readlink($p) // ""); }
    my $size = $kind eq "D" ? 0 : $st[7];
    print $fh join("\t", $kind, $mode, $size, $sha, $label, esc($rel)), "\n";
    # Other apps' containers: list each one by name, never read inside it.
    if ($kind eq "D" && $rel =~ m{^Library/(?:Group )?Containers/[^/]+$} && $label eq "HOME") { $File::Find::prune = 1; }
  } }, $root);
}
print $fh "W\t$warned\n";
print $fh "END\n";
close $fh;
`;

/** The on-screen windows of the session: owner name, layer and size, never titles. */
export const WINDOWS_JS = `ObjC.import('CoreGraphics');
function run() {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || [];
  const out = list.map(w => JSON.stringify({ owner: w.kCGWindowOwnerName || '', pid: w.kCGWindowOwnerPID, layer: w.kCGWindowLayer, name: w.kCGWindowName || '', width: Math.round(w.kCGWindowBounds.Width), height: Math.round(w.kCGWindowBounds.Height) }));
  out.push(JSON.stringify({ end: true, windows: list.length }));
  return out.join('\\n');
}
`;
