#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static int fault, failed_fd, failures_at_site;

static int fail_setup(int fd) {
    failures_at_site++;
    failed_fd = fd;
    errno = EIO;
    return -1;
}

#define fcntl(fd, command, ...) \
    ((command) == fault ? fail_setup(fd) : fcntl(fd, command, ##__VA_ARGS__))
#include "../yen-vt/Sources/YenVTPTY/yen_vt_pty.c"
#undef fcntl

static int check(int operation) {
    int gate[2], master = -1;
    if (pipe(gate)) return 1;
    char *args[] = {"true", NULL};
    char *env[] = {NULL};
    failures_at_site = 0;
    failed_fd = -1;
    fault = operation;
    pid_t result = yen_vt_pty_spawn(&master, 80, 24, 0, 0, "/usr/bin/true", args, env, NULL, gate);
    close(gate[0]);
    close(gate[1]);

    // This fixture has only one child. Failure must leave no pid for the caller.
    pid_t child = waitpid(-1, NULL, WNOHANG);
    int reaped = child == -1 && errno == ECHILD;
    if (master >= 0) close(master);
    if (child == 0) {
        if (result > 0) kill(result, SIGKILL);
        while (waitpid(-1, NULL, 0) == -1 && errno == EINTR) {}
    }
    int closed = failed_fd >= 0 && fcntl(failed_fd, F_GETFD) == -1 && errno == EBADF;
    if (operation == F_GETFD)
        printf("getfd failures %d, returned pid %d\n", failures_at_site, result > 0);
    else
        printf("setup %d, error %d, closed %d, reaped %d\n", operation, -result, closed, reaped);
    return result != -EIO || master != -1 || !closed || !reaped || failures_at_site != 1;
}

int main(void) {
    int failures = check(F_GETFL);
    failures += check(F_SETFL);
    failures += check(F_SETFD);
    failures += check(F_GETFD);
    return failures;
}
