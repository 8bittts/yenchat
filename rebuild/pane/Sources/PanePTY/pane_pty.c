// The pseudo-terminal is the host's (guide-effects: the library has no pty).
// forkpty runs in C so the child only calls exec and _exit after the fork.
#include "pane_pty.h"

#include <fcntl.h>
#include <sys/ioctl.h>
#include <unistd.h>
#include <util.h>

pid_t pane_pty_spawn(int *master_fd, unsigned short cols, unsigned short rows,
                     unsigned short width_px, unsigned short height_px,
                     const char *path, char *const argv[], char *const envp[]) {
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  int fd = -1;
  pid_t child = forkpty(&fd, NULL, NULL, &ws);
  if (child < 0) return -1;
  if (child == 0) {
    execve(path, argv, envp);
    _exit(127);
  }
  int flags = fcntl(fd, F_GETFL);
  if (flags < 0 || fcntl(fd, F_SETFL, flags | O_NONBLOCK) < 0) {
    close(fd);
    return -1;
  }
  *master_fd = fd;
  return child;
}

int pane_pty_resize(int master_fd, unsigned short cols, unsigned short rows,
                    unsigned short width_px, unsigned short height_px) {
  struct winsize ws = {
      .ws_row = rows, .ws_col = cols, .ws_xpixel = width_px, .ws_ypixel = height_px};
  return ioctl(master_fd, TIOCSWINSZ, &ws);
}
