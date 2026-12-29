// The pseudo-terminal belongs to the host: the library has no pty
// (guide-effects). Prepare the spawn actions before the fork, while
// allocation and locks are safe.
#include "yen_vt_pty.h"

#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <spawn.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

// The kernel frees the number of a closed terminal before it removes the node in /dev
// (xnu bsd/kern/tty_ptmx.c ptmx_free_ioctl). A terminal that takes the number in between never
// gets a node, and grantpt on it never returns (tty_dev.c _devfs_setattr). So take only a terminal
// with a new node, which is root's with mode 0620, and hold a bad one until the next has its number.
static int open_master(char name[128]) {
  // xnu bsd/sys/errno.h EREDRIVEOPEN, which reaches a start that loses a number to another one.
  const int open_again = -6;
  int bad = -1;
  for (int attempt = 0; attempt < 16; attempt++) {
    int fd = open("/dev/ptmx", O_RDWR | O_NOCTTY | O_CLOEXEC);
    int error = errno;
    if (fd < 0 && error == open_again) continue;
    if (bad >= 0) close(bad);
    if (fd < 0) {
      errno = error;
      return -1;
    }
    struct stat node;
    if (ioctl(fd, TIOCPTYGNAME, name) == 0 && stat(name, &node) == 0 && node.st_uid == 0 &&
        (node.st_mode & ALLPERMS) == 0620)
      return fd;
    bad = fd;
  }
  if (bad >= 0) close(bad);
  errno = EAGAIN;
  return -1;
}

// openpty without its static name buffer, so starts need no lock between them.
static int open_pair(int *child_side, struct winsize *ws) {
  char name[128];
  int fd = open_master(name);
  if (fd < 0) return -1;
  if (grantpt(fd) == 0 && unlockpt(fd) == 0 &&
      (*child_side = open(name, O_RDWR | O_NOCTTY | O_CLOEXEC)) >= 0) {
    (void)ioctl(*child_side, TIOCSWINSZ, ws);
    return fd;
  }
  int error = errno;
  close(fd);
  errno = error;
  return -1;
}

#if __has_feature(thread_sanitizer)
// fork() first stops the sanitizer, then waits for the locks of libSystem and Objective-C.
// A thread that holds one of those locks waits for the sanitizer, so neither goes on.
// This fork stops only the sanitizer. That is enough here: before exec the child makes
// system calls only and needs none of those locks.
pid_t __fork(void);
void _mach_fork_child(void);
void _pthread_atfork_prepare_handlers(void);
void _pthread_atfork_parent_handlers(void);
void _pthread_atfork_child_handlers(void);

static pid_t fork_child(void) {
  _pthread_atfork_prepare_handlers();
  pid_t child = __fork();
  int fork_errno = errno;
  if (child == 0) {
    // With no other thread, the sanitizer starts one of its own in the child.
    _mach_fork_child();
    _pthread_atfork_child_handlers();
  } else {
    _pthread_atfork_parent_handlers();
  }
  errno = fork_errno;
  return child;
}
#else
static pid_t fork_child(void) { return fork(); }
#endif

// The file limit that a child gets. An app raises its own for its many panes.
static struct rlimit file_limit;
static int has_file_limit;

void yen_vt_pty_keep_file_limit(void) {
  has_file_limit = getrlimit(RLIMIT_NOFILE, &file_limit) == 0;
}

pid_t yen_vt_pty_spawn(int *master_fd, unsigned short cols, unsigned short rows,
                       unsigned short width_px, unsigned short height_px,
                       const char *path, char *const argv[], char *const envp[],
                       const char *cwd, const int ready[2]) {
  return yen_vt_pty_spawn_with_stage(master_fd, cols, rows, width_px, height_px, path,
                                     argv, envp, cwd, ready, NULL);
}

pid_t yen_vt_pty_spawn_with_stage(int *master_fd, unsigned short cols, unsigned short rows,
                                 unsigned short width_px, unsigned short height_px,
                                 const char *path, char *const argv[], char *const envp[],
                                 const char *cwd, const int ready[2], yen_vt_pty_stage *stage) {
  if (stage) *stage = YEN_VT_PTY_STAGE_PREPARE;
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  // An open descriptor can exceed the current file limit. Let the kernel
  // close everything except the three streams login_tty attaches to the tty.
  posix_spawnattr_t attrs;
  posix_spawn_file_actions_t actions;
  int error = posix_spawnattr_init(&attrs);
  if (error) return -error;
  error = posix_spawn_file_actions_init(&actions);
  if (error) {
    posix_spawnattr_destroy(&attrs);
    return -error;
  }
  error = posix_spawnattr_setflags(&attrs, POSIX_SPAWN_SETEXEC | POSIX_SPAWN_CLOEXEC_DEFAULT);
  for (int stream = STDIN_FILENO; !error && stream <= STDERR_FILENO; stream++)
    error = posix_spawn_file_actions_addinherit_np(&actions, stream);
  if (error) {
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attrs);
    return -error;
  }

  int child_side = -1;
  int fd = open_pair(&child_side, &ws);
  pid_t child = fd < 0 ? -1 : fork_child();
  int spawn_errno = errno;
  if (child != 0) {
    if (child_side >= 0) close(child_side);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attrs);
  }
  if (child < 0) {
    if (fd >= 0) close(fd);
    if (stage) *stage = YEN_VT_PTY_STAGE_FORKPTY;
    return -spawn_errno;
  }
  if (child == 0) {
    close(fd);
    if (login_tty(child_side) != 0) _exit(126);
    // The caller is a dispatch thread, whose blocked signals and ignored
    // dispositions a child would inherit across execve: a shell that cannot
    // receive SIGTERM or SIGINT. Reset both to the defaults.
    struct sigaction dfl;
    dfl.sa_handler = SIG_DFL;
    dfl.sa_flags = 0;
    sigemptyset(&dfl.sa_mask);
    for (int sig = 1; sig < NSIG; sig++) {
      if (sig != SIGKILL && sig != SIGSTOP) sigaction(sig, &dfl, NULL);
    }
    sigset_t none;
    sigemptyset(&none);
    sigprocmask(SIG_SETMASK, &none, NULL);
    if (ready != NULL) {
      close(ready[1]);
      char byte;
      ssize_t n;
      do {
        n = read(ready[0], &byte, 1);
      } while (n < 0 && errno == EINTR);
      close(ready[0]);
      if (n != 1 || byte == 0) _exit(126);
    }
    // The reference sets IUTF8 so a plain line erases whole characters (src/pty.zig),
    // and starts in the inherited folder when it cannot enter cwd (src/Command.zig).
    struct termios tty;
    if (tcgetattr(STDIN_FILENO, &tty) == 0) {
      tty.c_iflag |= IUTF8;
      tcsetattr(STDIN_FILENO, TCSANOW, &tty);
    }
    if (cwd != NULL) (void)chdir(cwd);
    if (has_file_limit) (void)setrlimit(RLIMIT_NOFILE, &file_limit);
    posix_spawn(NULL, path, &actions, &attrs, argv, envp);
    _exit(127);
  }
  int master_error = 0;
  int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
    master_error = errno;
    close(fd);
  }
  if (master_error) {
    // The caller gets no pid on error and may still hold the launch pipe open.
    kill(child, SIGKILL);
    while (waitpid(child, NULL, 0) == -1 && errno == EINTR) {}
    if (stage) *stage = YEN_VT_PTY_STAGE_MASTER;
    return -master_error;
  }
  if (stage) *stage = YEN_VT_PTY_STAGE_NONE;
  *master_fd = fd;
  return child;
}

int yen_vt_pty_open_child_side(int master_fd) {
  char name[128];
  if (ioctl(master_fd, TIOCPTYGNAME, name) != 0) return -1;
  return open(name, O_RDWR | O_NOCTTY | O_CLOEXEC);
}

int yen_vt_pty_resize(int master_fd, unsigned short cols, unsigned short rows,
                      unsigned short width_px, unsigned short height_px) {
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  return ioctl(master_fd, TIOCSWINSZ, &ws);
}

pid_t yen_vt_pty_foreground(int master_fd) { return tcgetpgrp(master_fd); }
