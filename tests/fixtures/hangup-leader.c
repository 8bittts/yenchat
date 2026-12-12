/* A session leader between a pty and a shell, as login is.
 * The shell must not be the session leader: a shell that is its own
 * leader does not show the second hang-up. Closing the master is the
 * first hang-up. The leader outlives it: the end of a session leader
 * sends a hang-up of its own at a point the test does not control, and
 * one that comes before the exit hook ignores it is the measured residual
 * of BDF-app.detect-file-left-at-hang-up, not what this test checks.
 * The second hang-up comes once the hook has removed a detect file,
 * which is the point the hook itself signals. It goes to every process
 * group of the session but the leader's: the shell runs the removal in a
 * job of its own, so a hang-up to the shell's group alone misses it.
 * Prints ready, start and hangup, and no path.
 * hangup=sent: the second hang-up went out while files were left.
 * hangup=late: the files were gone before it could go out.
 * hangup=none: the shell ended and removed no file.
 */
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <libproc.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/event.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

static int detect_count(const char *dir) {
	DIR *d = opendir(dir);
	int n = 0;
	struct dirent *ent;

	if (d == NULL) return -1;
	while ((ent = readdir(d)) != NULL) {
		if (strncmp(ent->d_name, "yen-ide-detect-", 15) == 0) n++;
	}
	closedir(d);
	return n;
}

static int wait_ready(int master, int *pid) {
	char acc[16384];
	size_t len = 0;

	acc[0] = '\0';
	*pid = 0;
	while (strstr(acc, "YENHUPREADY") == NULL) {
		char buf[1024];
		ssize_t n = read(master, buf, sizeof buf);
		char *mark;

		if (n <= 0) return -1;
		if (len + (size_t)n >= sizeof acc) return -1;
		memcpy(acc + len, buf, (size_t)n);
		len += (size_t)n;
		acc[len] = '\0';
		mark = strstr(acc, "YENHUPPID:");
		if (mark != NULL) *pid = atoi(mark + 10);
	}
	return *pid > 0 ? 0 : -1;
}

/* Processes of the session other than the leader: the shell and what its hook runs. */
static int session_left(pid_t sid) {
	static pid_t pids[16384];
	int n = proc_listallpids(pids, (int)sizeof pids);
	int left = 0;

	if (n <= 0) return -1;
	for (int i = 0; i < n; i++) {
		if (pids[i] > 0 && pids[i] != sid && getsid(pids[i]) == sid) left++;
	}
	return left;
}

/* Sends a hang-up to every process group of the session but the leader's:
 * the shell's, and the one its exit hook runs the removal in. Returns how
 * many groups it reached. */
static int hang_up_session(pid_t sid) {
	static pid_t pids[16384];
	static pid_t done[64];
	int n = proc_listallpids(pids, (int)sizeof pids);
	int groups = 0;

	for (int i = 0; i < n; i++) {
		pid_t group;
		int seen = 0;

		if (pids[i] <= 0 || pids[i] == sid || getsid(pids[i]) != sid) continue;
		group = getpgid(pids[i]);
		if (group <= 0 || group == sid) continue;
		for (int j = 0; j < groups; j++) seen |= done[j] == group;
		if (seen || groups == 64) continue;
		if (killpg(group, SIGHUP) == 0) done[groups++] = group;
	}
	return groups;
}

static void keep(int sig) { (void)sig; }

int main(int argc, char **argv) {
	const char *watch = getenv("YEN_HUP_WATCH");
	const char *hangup = "none";
	int master = -1;
	int slave = -1;
	int pid = 0;
	int start = 0;
	int status = 0;
	int dir = -1;
	int kq = -1;
	struct kevent ev[2];
	pid_t leader;

	if (argc < 2 || watch == NULL || watch[0] == '\0') return 2;
	/* A safety cap: no step below waits on a timer. */
	alarm(20);
	if (openpty(&master, &slave, NULL, NULL, NULL) != 0) return 1;
	leader = fork();
	if (leader < 0) return 1;
	if (leader == 0) {
		struct sigaction sa;
		pid_t shell;

		close(master);
		if (setsid() < 0) _exit(1);
		if (ioctl(slave, TIOCSCTTY, 0) < 0) _exit(1);
		/* A caught signal is reset by exec, so the shell keeps the default. */
		memset(&sa, 0, sizeof sa);
		sa.sa_handler = keep;
		sigaction(SIGHUP, &sa, NULL);
		shell = fork();
		if (shell < 0) _exit(1);
		if (shell == 0) {
			dup2(slave, 0);
			dup2(slave, 1);
			dup2(slave, 2);
			if (slave > 2) close(slave);
			execvp(argv[1], argv + 1);
			_exit(127);
		}
		close(slave);
		while (waitpid(shell, &status, 0) < 0) {
			if (errno != EINTR) _exit(1);
		}
		_exit(0);
	}
	close(slave);
	if (wait_ready(master, &pid) != 0) {
		printf("ready=0\nstart=0\n");
		return 2;
	}
	if (kill(-pid, 0) != 0) {
		printf("ready=1\nstart=0\n");
		return 3;
	}
	start = detect_count(watch);
	printf("ready=1\nstart=%d\n", start);
	fflush(stdout);
	if (start <= 0) return 4;
	dir = open(watch, O_RDONLY | O_EVTONLY);
	kq = kqueue();
	if (dir < 0 || kq < 0) return 1;
	EV_SET(&ev[0], dir, EVFILT_VNODE, EV_ADD | EV_CLEAR, NOTE_WRITE, 0, NULL);
	EV_SET(&ev[1], pid, EVFILT_PROC, EV_ADD | EV_ONESHOT, NOTE_EXIT, 0, NULL);
	if (kevent(kq, ev, 2, NULL, 0, NULL) != 0) return 1;
	/* First hang-up: the terminal closes. */
	close(master);
	/* Wait for the hook to remove a file, or for the shell to end. */
	for (int ended = 0;;) {
		struct kevent got;
		int now = detect_count(watch);

		if (now >= 0 && now < start) {
			hangup = now > 0 && hang_up_session(leader) > 0 ? "sent" : "late";
			break;
		}
		if (ended) break;
		if (kevent(kq, NULL, 0, &got, 1, NULL) < 0) {
			if (errno != EINTR) return 1;
		} else if (got.filter == EVFILT_PROC) {
			ended = 1;
		}
	}
	printf("hangup=%s\n", hangup);
	fflush(stdout);
	while (waitpid(leader, &status, 0) < 0) {
		if (errno != EINTR) return 1;
	}
	/* The deleter ignores hang-up and can outlive the shell: wait for it to end. */
	while (session_left(leader) > 0) usleep(2000);
	return 0;
}
