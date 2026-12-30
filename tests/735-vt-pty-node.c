#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>

// The first `bad` terminals show what a start sees when it takes a number whose old node is not gone yet:
// no node, or the node of the user who had the number before. Two starts can also want the same number, and
// the loser then sees the kernel's own request to open again (xnu bsd/sys/errno.h EREDRIVEOPEN).
enum { gone, stale, raced };
static int bad, kind, refuse, looked, granted_bad, granted;
static dev_t last_bad;

__attribute__((unused)) static int look(const char *path, struct stat *node) {
    int result = (stat)(path, node);
    if (result || kind == raced || looked++ >= bad) return result;
    last_bad = node->st_rdev;
    if (kind == gone) return errno = ENOENT, -1;
    node->st_uid = getuid();
    return 0;
}

__attribute__((unused)) static int grant(int master) {
    char name[128];
    struct stat node;
    if (kind != raced && looked <= bad) granted_bad++;
    if (ioctl(master, TIOCPTYGNAME, name) || (stat)(name, &node) || node.st_rdev == last_bad) granted_bad++;
    granted++;
    if (refuse) return errno = EACCES, -1;
    return (grantpt)(master);
}

static int opened;
__attribute__((unused)) static int open_or_lose(const char *path, int flags) {
    if (kind == raced && !strcmp(path, "/dev/ptmx") && opened++ < bad) return errno = -6, -1;
    return (open)(path, flags);
}

#define open(path, flags) open_or_lose(path, flags)
#define stat(path, node) look(path, node)
#define grantpt(master) grant(master)
#include "../yen-vt/Sources/YenVTPTY/yen_vt_pty.c"
#undef grantpt
#undef stat
#undef open

static int descriptors(void) {
    int count = 0;
    for (int fd = 0; fd < 256; fd++) count += fcntl(fd, F_GETFD) != -1;
    return count;
}

static int check(int count, int which) {
    bad = count;
    kind = which;
    looked = opened = granted_bad = granted = 0;
    last_bad = 0;
    char *args[] = {"true", NULL};
    char *env[] = {NULL};
    int master = -1, status = -1, before = descriptors();
    yen_vt_pty_stage stage;
    pid_t child = yen_vt_pty_spawn_with_stage(&master, 80, 24, 0, 0, "/usr/bin/true", args, env, NULL, NULL, &stage);
    int private = child > 0 && fcntl(master, F_GETFD) == FD_CLOEXEC;
    if (private) {
        while (waitpid(child, &status, 0) == -1 && errno == EINTR) {}
        close(master);
    }
    int left = descriptors() - before;
    printf("bad %d kind %d: started %d, private %d, stage %d, looked %d, granted %d, granted bad %d, status %d, left open %d\n",
           count, which, child > 0, private, stage, looked, granted, granted_bad, status, left);
    if (granted_bad || left) return 1;
    if (refuse) return child != -EACCES || stage != YEN_VT_PTY_STAGE_FORKPTY;
    if (count > 100) return child != -EAGAIN || stage != YEN_VT_PTY_STAGE_FORKPTY || granted;
    return child <= 0 || status || (which == raced ? opened : looked) != count + 1 || granted != 1;
}

int main(void) {
    alarm(8);
    int failures = check(0, gone) + check(1, gone) + check(1, stale) + check(3, gone) + check(1000, gone) +
                   check(1, raced) + check(3, raced) + check(1000, raced);
    refuse = 1;
    return failures + check(0, gone);
}
