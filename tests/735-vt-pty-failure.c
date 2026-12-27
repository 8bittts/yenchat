#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

enum { prepare_fault = -2, fork_fault = -3 };
static int fault, failed_fd, attempts, failures_at_site;

static int fail_setup(int fd) {
    failures_at_site++;
    failed_fd = fd;
    errno = EIO;
    return -1;
}

#define posix_spawnattr_init(attrs) \
    (fault == prepare_fault ? ENXIO : posix_spawnattr_init(attrs))
#define forkpty(...) \
    (++attempts, fault == fork_fault ? (errno = ENXIO, -1) : forkpty(__VA_ARGS__))
#define fcntl(fd, command, ...) \
    ((command) == fault ? fail_setup(fd) : fcntl(fd, command, ##__VA_ARGS__))
#include "../yen-vt/Sources/YenVTPTY/yen_vt_pty.c"
#undef fcntl
#undef forkpty
#undef posix_spawnattr_init

static int check(int operation, yen_vt_pty_stage expected) {
    int gate[2], master = -1;
    if (pipe(gate)) return 1;
    char *args[] = {"true", NULL};
    char *env[] = {NULL};
    failures_at_site = 0;
    failed_fd = -1;
    attempts = 0;
    fault = operation;
    yen_vt_pty_stage stage = YEN_VT_PTY_STAGE_NONE;
    pid_t result = expected == YEN_VT_PTY_STAGE_NONE
        ? yen_vt_pty_spawn(&master, 80, 24, 0, 0, "/usr/bin/true", args, env, NULL, gate)
        : yen_vt_pty_spawn_with_stage(&master, 80, 24, 0, 0, "/usr/bin/true", args, env, NULL, gate, &stage);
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
    if (expected == YEN_VT_PTY_STAGE_NONE)
        printf("setup %d, error %d, closed %d, reaped %d\n", operation, -result, closed, reaped);
    else
        printf("stage %d, error %d, attempts %d, descriptor failures %d\n", stage, -result, attempts, failures_at_site);
    int setup = operation == prepare_fault || operation == fork_fault;
    return result != (setup ? -ENXIO : -EIO) || master != -1 || !reaped ||
           (setup ? failed_fd != -1 : (!closed || failures_at_site != 1)) || stage != expected || attempts != (operation != prepare_fault);
}

int main(void) {
    int failures = check(F_GETFL, YEN_VT_PTY_STAGE_NONE);
    failures += check(F_SETFL, YEN_VT_PTY_STAGE_NONE);
    failures += check(F_SETFD, YEN_VT_PTY_STAGE_NONE);
    failures += check(prepare_fault, YEN_VT_PTY_STAGE_PREPARE);
    failures += check(fork_fault, YEN_VT_PTY_STAGE_FORKPTY);
    failures += check(F_GETFL, YEN_VT_PTY_STAGE_MASTER);
    failures += check(F_GETFD, YEN_VT_PTY_STAGE_MASTER);
    failures += check(F_SETFD, YEN_VT_PTY_STAGE_MASTER);
    return failures;
}
