// The pseudo-terminal belongs to the host: the library has no pty
// (guide-effects). Prepare the spawn actions before forkpty, while
// allocation and locks are safe.
#include "yen_vt_pty.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <spawn.h>
#include <sys/ioctl.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>
#include <util.h>

// forkpty finds the slave name through ptsname(), which keeps it in one static
// buffer, so two panes starting at once could open each other's slave.
// Spawns are serialized; the child never touches the lock.
static pthread_mutex_t spawn_lock = PTHREAD_MUTEX_INITIALIZER;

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
  // close everything except the three streams forkpty attaches to the tty.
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

  int fd = -1;
  pthread_mutex_lock(&spawn_lock);
  pid_t child = forkpty(&fd, NULL, NULL, &ws);
  int spawn_errno = errno;
  int master_error = 0;
  if (child > 0) {
    // Close-on-exec before the lock is released, so no later spawn leaks it.
    int fdflags = fcntl(fd, F_GETFD);
    if (fdflags < 0 || fcntl(fd, F_SETFD, fdflags | FD_CLOEXEC) < 0) {
      master_error = errno;
      close(fd);
    }
  }
  if (child != 0) {
    pthread_mutex_unlock(&spawn_lock);
    posix_spawn_file_actions_destroy(&actions);
    posix_spawnattr_destroy(&attrs);
  }
  if (child < 0) {
    if (stage) *stage = YEN_VT_PTY_STAGE_FORKPTY;
    return -spawn_errno;
  }
  if (child == 0) {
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
  if (!master_error) {
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
      master_error = errno;
      close(fd);
    }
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
