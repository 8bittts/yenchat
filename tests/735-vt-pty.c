#include "yen_vt_pty.h"
#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

enum { high = 192, low = 42 };

static int limit(rlim_t value) {
    struct rlimit files;
    if (getrlimit(RLIMIT_NOFILE, &files)) return -1;
    files.rlim_cur = value;
    return setrlimit(RLIMIT_NOFILE, &files);
}

static int closed(int fd) {
    return fcntl(fd, F_GETFD) == -1 && errno == EBADF;
}

int main(int argc, char **argv) {
    if (limit(256)) return 1;
    if (argc == 2) {
        if (!isatty(0) || !isatty(1) || !isatty(2)) return 2;
        if (tcgetpgrp(0) != getpgrp()) return 3;
        if (!closed(low)) return 4;
        if (!closed(high)) return 5;
        return 0;
    }
    int fd = open("/dev/null", O_RDONLY);
    if (fd < 0 || dup2(fd, high) != high || dup2(fd, low) != low) return 6;
    if (limit(128)) return 7;
    char *args[] = {argv[0], "child", NULL};
    char *env[] = {NULL};
    int master, status;
    int ready[2];
    if (pipe(ready)) return 10;
    pid_t pid = yen_vt_pty_spawn(&master, 80, 24, 0, 0, argv[0], args, env, NULL, ready);
    close(ready[0]);
    if (pid <= 0 || write(ready[1], "x", 1) != 1) return 11;
    close(ready[1]);
    if (waitpid(pid, &status, 0) != pid || !WIFEXITED(status)) return 8;
    close(master);
    if (limit(256) || fcntl(low, F_GETFD) != 0 || fcntl(high, F_GETFD) != 0) return 9;
    printf("PTY child status %d (4 = inherited low fd, 5 = inherited high fd)\n", WEXITSTATUS(status));
    return WEXITSTATUS(status);
}
