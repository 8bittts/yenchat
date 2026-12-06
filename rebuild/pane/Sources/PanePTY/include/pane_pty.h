#ifndef PANE_PTY_H
#define PANE_PTY_H

#include <sys/types.h>

// Spawn `path` on a new pseudo-terminal of the given size. The child gets
// exactly `envp` as its environment. Returns the child pid, or -1, and stores
// the non-blocking master descriptor in *master_fd.
pid_t pane_pty_spawn(int *master_fd, unsigned short cols, unsigned short rows,
                     unsigned short width_px, unsigned short height_px,
                     const char *path, char *const argv[], char *const envp[]);

// Tell the kernel (and so the child) the new window size. Returns 0 or -1.
int pane_pty_resize(int master_fd, unsigned short cols, unsigned short rows,
                    unsigned short width_px, unsigned short height_px);

#endif
