// The programs the privacy and reliability run installs in the guest
// (`_docs/16-rebuild.md` → Privacy and reliability in the guest). Each one is
// Perl, which macOS ships, reads only what its user may read, and prints
// `key=value` markers with base names, classes and modes: never an address, a
// port, a user or a host name.

/**
 * Follow one process and every process it starts, by PID, parent PID and
 * start time, and sample their sockets with one `lsof` call per interval.
 * A process joins the tree when its parent is in the tree, or when its
 * executable lies in one of the app's own folders (a session daemon detaches
 * from its parent between two polls), and stays in it after its parent ends. A sample counts only when `lsof` listed an open file
 * of the root process; a process whose files `lsof` never listed is printed
 * as not sampled. A listener is a TCP socket in LISTEN or a UDP socket with a
 * local port and no remote end.
 * Arguments: root pid, seconds, sample interval, output prefix, file of
 * `<class> <address>` lines, then the app's own folders. `<prefix>.tree` gets `pid<TAB>start<TAB>name`.
 */
export const TRACK_PL = String.raw`use strict; use warnings; use Time::HiRes qw(time sleep);
$ENV{LC_ALL} = "C";
my ($root, $seconds, $every, $prefix, $classes, @own) = @ARGV;
my %class;
if (open(my $c, "<", $classes)) { while (<$c>) { $class{$2} = $1 if /^(\S+)\s+(\S+)$/; } }
my (%live, @all);
sub base { my $c = shift; $c =~ s{^.*/}{}; $c =~ s/^-//; return $c; }
sub own { my $c = shift; return scalar grep { index($c, $_) == 0 } @own; }
sub owner { my $u = shift; return $u == $< ? "self" : $u == 0 ? "root" : "other"; }
sub poll {
  open(my $p, "-|", "/bin/ps", "-axww", "-o", "pid=,ppid=,uid=,lstart=,comm=") or die "ps\n";
  my %now;
  while (<$p>) {
    next unless /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+?)\s*$/;
    $now{$1} = { pid => $1, ppid => $2, uid => $3, start => $4, name => base($5), own => own($5) };
  }
  close $p;
  for my $pid (keys %live) {
    if ($now{$pid} && $now{$pid}{start} eq $live{$pid}{start}) { $live{$pid}{name} = $now{$pid}{name}; $live{$pid}{uid} = $now{$pid}{uid}; }
    else { delete $live{$pid}; }
  }
  my $more = 1;
  while ($more) {
    $more = 0;
    for my $pid (keys %now) {
      next if $live{$pid} || $pid == $$ || !($live{$now{$pid}{ppid}} || $now{$pid}{own});
      $live{$pid} = { %{$now{$pid}}, sampled => 0 }; push @all, $live{$pid}; $more = 1;
    }
  }
  return \%now;
}
sub scope { my $h = shift; return $h eq "*" ? "any" : $h =~ /^(127\.|\[?::1\]?$|localhost$)/ ? "loopback" : "address"; }
sub remote_class {
  my $h = shift; $h =~ s/^\[|\]$//g;
  return "loopback" if $h =~ /^(127\.|::1$|localhost$)/;
  return $class{$h} if $class{$h};
  return "apple" if $h =~ /^(17\.|2620:149:|2a01:b740:|2403:300:)/i;
  return "private" if $h =~ /^(10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|fe80:|f[cd][0-9a-f]{2}:)/i;
  return "other";
}
my (%listen, %remote, %unix);
sub file {
  my ($who, $f) = @_; my ($t, $proto, $n, $st) = map { $_ // "" } @{$f}{qw(t P n T)};
  if ($t eq "IPv4" || $t eq "IPv6") {
    if ($n =~ /->(.+):[^:]+$/) { $remote{"$who|$proto|" . remote_class($1)} = 1; return; }
    my ($h, $port) = $n =~ /^(.*):([^:]+)$/ or return;
    $listen{"$who|$proto|" . scope($h)} = 1 if ($proto eq "TCP" && $st eq "LISTEN") || ($proto eq "UDP" && $port ne "*");
  } elsif ($t eq "unix" && $n =~ m{^/}) {
    $n =~ s/^\Q$ENV{HOME}\E/HOME/; $n =~ s{^(/private)?\Q$ENV{DARWIN}\E}{DARWIN} if $ENV{DARWIN}; $n =~ s{ type=.*$}{}; $unix{"$who|$n"} = 1;
  }
}
sub sample {
  my $pids = join(",", sort { $a <=> $b } keys %live); return 0 unless $pids;
  open(my $l, "-|", "exec /usr/sbin/lsof -nP -F pftPnT -p $pids 2>/dev/null") or return 0;
  my ($pid, $f, $root_seen) = (0, undef, 0);
  my $flush = sub { file($live{$pid}{name}, $f) if $f && $live{$pid}; $f = undef; };
  while (<$l>) {
    chomp; my ($k, $v) = /^(.)(.*)$/ or next;
    if ($k eq "p") { $flush->(); $pid = $v; }
    elsif ($k eq "f") { $flush->(); $f = {}; $live{$pid}{sampled} = 1 if $live{$pid}; $root_seen = 1 if $pid == $root; }
    elsif ($f && $k eq "T") { $f->{T} = $1 if $v =~ /^ST=(.+)$/; }
    elsif ($f) { $f->{$k} = $v; }
  }
  $flush->(); close $l;
  return $root_seen;
}
my $first = poll();
if ($first->{$root}) { $live{$root} = { %{$first->{$root}}, sampled => 0 }; push @all, $live{$root}; }
my ($t0, $next, $samples, $empty, $polls) = (time, 0, 0, 0, 0);
my $alive = "yes"; my $spent = 0;
while (1) {
  poll(); $polls++; $spent = time - $t0;
  if (!$live{$root}) { $alive = "no"; last; }
  if ($spent >= $next) { sample() ? $samples++ : $empty++; $next = $spent + $every; }
  last if time - $t0 >= $seconds;
  sleep 0.2;
}
$spent = time - $t0 if $alive eq "yes";
printf "alive_seconds=%d\nalive_at_end=%s\npolls=%d\nsamples=%d\nempty_samples=%d\n", $spent, $alive, $polls, $samples, $empty;
my %proc;
for my $p (@all) {
  my $k = $p->{name} . "|" . owner($p->{uid}); my $end = $live{$p->{pid}} && $live{$p->{pid}} == $p;
  $proc{$k} //= { sampled => 0, end => 0 }; $proc{$k}{sampled} ||= $p->{sampled}; $proc{$k}{end}++ if $end;
}
my $n = 0;
for my $k (sort keys %proc) { $n++; print "proc_$n=$k|", ($proc{$k}{sampled} ? "yes" : "no"), "|$proc{$k}{end}\n"; }
print "proc_count=$n\n";
for my $s (["listener", \%listen], ["remote", \%remote], ["unix", \%unix]) {
  my $i = 0; for my $k (sort keys %{$s->[1]}) { $i++; print "$s->[0]_$i=$k\n"; } print "$s->[0]_count=$i\n";
}
open(my $t, ">", "$prefix.tree") or die "tree\n";
print $t "$_->{pid}\t$_->{start}\t$_->{name}\n" for @all;
close $t;`;

/**
 * Print which processes of a `.tree` file still run, by PID and start time.
 * With `end`, SIGKILL each of them that the user owns, wait, and print how
 * many are left. Arguments: tree file, `list` or `end`.
 */
export const LEFT_PL = String.raw`use strict; use warnings; $ENV{LC_ALL} = "C";
my ($file, $mode) = @ARGV;
sub left {
  open(my $p, "-|", "/bin/ps", "-axww", "-o", "pid=,stat=,lstart=") or die "ps\n"; my %now;
  while (<$p>) { $now{$1} = $3 if /^\s*(\d+)\s+(\S+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})/ && $2 !~ /^Z/; }
  die "no processes\n" unless %now;
  open(my $t, "<", $file) or die "no tree\n"; my @left;
  while (<$t>) { chomp; my ($pid, $start, $name) = split /\t/; push @left, [$pid, $name] if ($now{$pid} // "") eq $start; }
  return @left;
}
my @l = left();
if ($mode eq "end") { kill "KILL", $_->[0] for @l; sleep 2; printf "left_after_end=%d\n", scalar(left()); exit 0; }
my %n; $n{$_->[1]}++ for @l; my $i = 0;
for my $k (sort keys %n) { $i++; print "left_$i=$k|$n{$k}\n"; }
print "left_count=$i\n";`;

/**
 * The app's files, folders, links and sockets changed since a marker file,
 * under the home, /private/tmp and the per-user folders: type, mode, owner
 * and group class, whether another local user (a member of `staff`) may read
 * or write it through every folder above it, and whether an access list
 * allows anything. The paths are those with yen, zmx or sentry in them and
 * the parents the app creates. The user's document folders and the parts of
 * Library the app has no folder in are not opened. Argument: marker file.
 */
export const FILES_PL = String.raw`use strict; use warnings; use File::Find; use File::Basename;
my $marker = shift @ARGV; my $home = $ENV{HOME};
my $since = (stat($marker))[9] or die "no marker\n";
my $darwin = $ENV{DARWIN} or die "no per-user folder\n";
my %search;
sub bits { my ($mode, $gid) = @_; return $gid == 20 ? ($mode >> 3) & 7 : $mode & 7; }
sub searchable {
  my $d = shift; return $search{$d} if defined $search{$d};
  my @s = stat($d) or return $search{$d} = 0;
  my $ok = (bits($s[2], $s[5]) & 1) ? 1 : 0;
  $ok &&= searchable(dirname($d)) if $d ne "/";
  return $search{$d} = $ok;
}
my $n = 0;
sub show {
  my ($path, $label) = @_; my @s = lstat($path) or return;
  my $type = -l _ ? "link" : -d _ ? "folder" : -S _ ? "socket" : -f _ ? "file" : "other";
  my $reach = searchable(dirname($path)); my $b = bits($s[2], $s[5]);
  $b = 0 if $type eq "link";
  open(my $l, "-|", "/bin/ls", "-lde", $path) or die "ls\n"; my $acl = "no"; while (<$l>) { $acl = "yes" if /^\s*\d+: .* allow /; } close $l;
  printf "file_%d=%s|%04o|%s|%s|%s|%s|%s|%s\n", ++$n, $type, $s[2] & 07777, ($s[4] == $< ? "self" : $s[4] == 0 ? "root" : "other"),
    ($s[5] == 20 ? "staff" : "other"), ($reach && ($b & 4) ? "yes" : "no"), ($reach && ($b & 2) ? "yes" : "no"), $acl, $label;
}
for my $r ([$home, "HOME"], [$ENV{YEN_TMP_ROOT} // "/private/tmp", "TMP"], [$darwin, "DARWIN"]) {
  my ($dir, $name) = @$r;
  find({ no_chdir => 1, wanted => sub {
    my @s = lstat($_) or return; my $rel = substr($_, length($dir));
    return if $rel eq "" || $rel =~ m{/com\.apple\.metal};
    if ($name eq "HOME" && ($rel =~ m{^/(Desktop|Documents|Downloads|Movies|Music|Pictures|Public|\.Trash)$}
      || $rel =~ m{^/Library/(?!(Application Support|Caches|HTTPStorages|Logs|Preferences|Saved Application State|WebKit)(/|$))}
      || $rel =~ m{^/Library/(Application Support|Caches)/(?!.*(yen|sentry))}i)) { $File::Find::prune = 1; return; }
    return unless $rel =~ /yen|zmx|sentry/i || $rel =~ m{^/\.(local|local/state|cache|config)$};
    show($_, $name . $rel) if $s[9] >= $since || $s[10] >= $since;
  } }, $dir);
}
print "file_count=$n\n";`;

/**
 * The positive controls of the tracker: a process with a TCP listener on
 * loopback, a Unix socket and one connection to Apple's connectivity host,
 * and a child of it with a bound UDP socket. It prints `ready` and waits to
 * be ended. Arguments: Unix socket path, host.
 */
export const CONTROL_PL = String.raw`use strict; use warnings; use IO::Socket::INET; use IO::Socket::UNIX;
my ($path, $host) = @ARGV; $| = 1;
my $tcp = IO::Socket::INET->new(Listen => 1, LocalAddr => "127.0.0.1", Proto => "tcp") or die "tcp\n";
my $unix = IO::Socket::UNIX->new(Local => $path, Listen => 1) or die "unix\n";
my $out = $host eq "none" ? 1 : IO::Socket::INET->new(PeerAddr => $host, PeerPort => 80, Proto => "tcp", Timeout => 10);
my $kid = fork();
if (!$kid) { close $tcp; close $unix; my $udp = IO::Socket::INET->new(LocalAddr => "127.0.0.1", Proto => "udp") or die "udp\n"; sleep 120; exit 0; }
print "ready\n"; sleep 120;`;

/**
 * The output load of a cycle: lines without a pause on standard output, and
 * at most twice a second one `<epoch> <lines>` line in the progress file. A
 * terminal that stops reading stops the progress. Argument: progress file.
 */
export const LOAD_PL = String.raw`use strict; use warnings; use Time::HiRes qw(time);
my $file = shift @ARGV; my ($n, $last) = (0, 0); my $text = "yen load " x 12;
while (1) {
  print "\e[3", $n % 8, "m$n $text\e[0m\n" or exit 1; $n++;
  if ($n % 200 == 0 && time - $last >= 0.5) { $last = time; open(my $f, ">>", $file) or exit 1; printf $f "%.2f %d\n", $last, $n; close $f; }
}`;
