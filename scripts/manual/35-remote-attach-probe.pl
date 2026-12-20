#!/usr/bin/perl
# Drive `yen sessions attach --host` in a pty, cut its link, and watch it reattach.
#
# Usage: perl 35-remote-attach-probe.pl <yen> <session-id> <sshd-pid> <cut> <log>
#
# The pty comes from /usr/bin/script, so the probe needs only the system perl
# and no Command Line Tools. The session prints tick-<n> every second. <cut> is
# "kill" (end the sshd child, as a crashed peer or closed connection would) or
# "stall" (stop it, as a dead network or a sleeping Mac would, so only ssh
# keepalives notice). Passes when the ticks keep counting up after the
# reconnect, which proves the same session came back. Called by
# 35-verify-remote-attach-loopback.sh with YEN_SSH_BIN and YEN_REMOTE_APP set;
# every ZMX_* variable is dropped.
use strict;
use warnings;
use IPC::Open2;
use POSIX ();
use Time::HiRes qw(time);

my ($yen, $session, $sshd_pid, $cut, $log_path) = @ARGV;
die "usage: 35-remote-attach-probe.pl <yen> <session-id> <sshd-pid> <cut> <log>\n"
    unless defined $log_path && ($cut eq 'kill' || $cut eq 'stall');
delete $ENV{$_} for grep { /^ZMX_/ } keys %ENV;
$ENV{YEN_SSH_RETRY_MAX_DELAY} = '1';
$ENV{TERM} = 'xterm-256color';
open(my $log, '>>', $log_path) or die "cannot open $log_path: $!\n";
$log->autoflush(1);
sub say_line { print $log "[$cut] $_[0]\n"; }

# script(1) gives the attach a terminal; -F flushes each write, so the ticks
# arrive as they are printed. Its stdin stays open: the detach key goes in
# through it at the end.
my $pid = open2(my $from, my $to, '/usr/bin/script', '-q', '-F', '/dev/null',
    $yen, 'sessions', 'attach', '--host', 'yen-loop', $session);
$to->autoflush(1);
my $out = '';

sub pump {
    my ($seconds, $until) = @_;
    my $end = time() + $seconds;
    while (time() < $end) {
        my $bits = '';
        vec($bits, fileno($from), 1) = 1;
        next unless select(my $ready = $bits, undef, undef, 0.1) > 0;
        my $n = sysread($from, my $chunk, 65536);
        return unless $n;
        $out .= $chunk;
        return if $until && $until->($out);
    }
}

sub children {
    my ($ppid) = @_;
    open(my $p, '-|', '/usr/bin/pgrep', '-P', $ppid) or return ();
    my @found = map { /^(\d+)$/ ? ($1) : () } <$p>;
    close($p);
    return @found;
}

sub ticks { return ($_[0] =~ /tick-(\d+)/g); }
sub last3 { my @t = @_; my $from = @t > 3 ? @t - 3 : 0; return '[' . join(', ', @t[$from .. $#t]) . ']'; }
sub max_of { my $m; for (@_) { $m = $_ if !defined $m || $_ > $m } return $m; }

pump(4);
my @before = ticks($out);
my @connection = children($sshd_pid);
say_line('attached: last ticks ' . last3(@before) . ', sshd connections [' . join(', ', @connection) . ']');
my $mark = length($out);
my @stopped;
for my $child (@connection) {
    if ($cut eq 'kill') {
        kill 'TERM', $child;
    } else {
        # The privileged child forks the one that carries the session's traffic.
        for my $grandchild (children($child)) {
            kill 'STOP', $grandchild;
            push @stopped, $grandchild;
        }
    }
}
say_line("cut the link ($cut)");
my $started = time();
pump($cut eq 'stall' ? 60 : 8, sub { index(substr($_[0], $mark), 'reconnecting') >= 0 });
say_line(sprintf('status line after %.1fs', time() - $started));
pump(6);
my $text = substr($out, $mark);
my @after = ticks($text);
say_line('after reconnect: ticks ' . last3(@after) . ', sshd connections [' . join(', ', children($sshd_pid)) . ']');
for my $line (split /\r?\n/, $text) {
    next unless $line =~ /yen sessions:|Connection|Timeout/;
    (my $trimmed = $line) =~ s/^\s+|\s+$//g;
    say_line("stderr: $trimmed");
}
kill 'KILL', $_ for @stopped;

print $to "\x1c";    # zmx detach key; the session keeps running
pump(3);
close($to);
waitpid($pid, 0);
my $status = $? >> 8;
say_line("attach exit after detach: $status");
my $ok = @before && @after && max_of(@after) >= max_of(@before) + 3 && index($text, 'reconnecting') >= 0;
say_line($ok ? 'REATTACHED' : 'FAILED');
exit($ok ? 0 : 1);
