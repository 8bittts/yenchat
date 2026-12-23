// The pseudo-terminal belongs to the host: the library has no pty
// (guide-effects). forkpty runs in C so the child only calls async-signal-safe
// functions (sigaction, sigprocmask, close, chdir, execve, _exit) between
// fork and exec.
#include "yen_vt_pty.h"

#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <util.h>

// forkpty finds the slave name through ptsname(), which keeps it in one static
// buffer, so two panes starting at once could open each other's slave.
// Spawns are serialized; the child never touches the lock.
static pthread_mutex_t spawn_lock = PTHREAD_MUTEX_INITIALIZER;

pid_t yen_vt_pty_spawn(int *master_fd, unsigned short cols, unsigned short rows,
                       unsigned short width_px, unsigned short height_px,
                       const char *path, char *const argv[], char *const envp[],
                       const char *cwd) {
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  int fd = -1;
  pthread_mutex_lock(&spawn_lock);
  pid_t child = forkpty(&fd, NULL, NULL, &ws);
  int spawn_errno = errno;
  if (child > 0) {
    // Close-on-exec before the lock is released, so no later spawn leaks it.
    int fdflags = fcntl(fd, F_GETFD);
    if (fdflags >= 0) fcntl(fd, F_SETFD, fdflags | FD_CLOEXEC);
  }
  if (child != 0) pthread_mutex_unlock(&spawn_lock);
  if (child < 0) return -spawn_errno;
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
    // Another pane's pty may have been opened by a concurrent thread before it
    // set close-on-exec; a child holding it would keep that pty alive.
    int limit = getdtablesize();
    for (int i = 3; i < limit; i++) close(i);
    if (cwd != NULL && chdir(cwd) != 0) _exit(126);
    execve(path, argv, envp);
    _exit(127);
  }
  int flags = fcntl(fd, F_GETFL);
  if (fd < 0 || flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0 ||
      fcntl(fd, F_SETFD, FD_CLOEXEC) < 0) {
    int saved = errno;
    close(fd);
    return -saved;
  }
  *master_fd = fd;
  return child;
}

int yen_vt_pty_resize(int master_fd, unsigned short cols, unsigned short rows,
                      unsigned short width_px, unsigned short height_px) {
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  return ioctl(master_fd, TIOCSWINSZ, &ws);
}

pid_t yen_vt_pty_foreground(int master_fd) { return tcgetpgrp(master_fd); }
