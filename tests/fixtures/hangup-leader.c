/* A session leader between a pty and a shell.
 * The shell must not be the session leader: a shell that is its own
 * leader does not show the second hang-up. Closing the master is the
 * first hang-up. Once detect files start to go, a second hang-up goes
 * to the shell's process group, which is the rm still running.
 * Prints two lines, ready and start, and no path.
 */
#include <dirent.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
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

int main(int argc, char **argv) {
	const char *watch = getenv("YEN_HUP_WATCH");
	int master = -1;
	int slave = -1;
	int pid = 0;
	int start = 0;
	int spins = 0;
	int status = 0;
	pid_t leader;

	if (argc < 2 || watch == NULL || watch[0] == '\0') return 2;
	alarm(20);
	if (openpty(&master, &slave, NULL, NULL, NULL) != 0) return 1;
	leader = fork();
	if (leader < 0) return 1;
	if (leader == 0) {
		pid_t shell;

		close(master);
		if (setsid() < 0) _exit(1);
		if (ioctl(slave, TIOCSCTTY, 0) < 0) _exit(1);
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
		if (waitpid(shell, &status, 0) < 0) _exit(1);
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
	/* First hang-up: the master closing signals the foreground group. */
	close(master);
	while (spins < 200) {
		int now;

		usleep(5000);
		spins++;
		now = detect_count(watch);
		if (now >= 0 && now < start) break;
		if (kill(pid, 0) != 0) break;
	}
	if (kill(-pid, SIGHUP) != 0) kill(pid, SIGHUP);
	if (waitpid(leader, &status, 0) < 0) return 1;
	/* The deleter ignores hang-up and can outlive the shell. */
	for (spins = 0; spins < 400; spins++) {
		if (detect_count(watch) <= 0) break;
		usleep(5000);
	}
	return 0;
}
