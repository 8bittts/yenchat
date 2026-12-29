#ifndef YEN_VT_PTY_H
#define YEN_VT_PTY_H

#include <sys/types.h>

// Give each later child the file limit that this process has now.
void yen_vt_pty_keep_file_limit(void);

// Start `path` on a new pseudo-terminal of the given size, in `cwd` when it is
// not NULL and can be entered, with exactly `envp` as its environment and a new session whose
// controlling terminal is the pty. Returns the child pid, or a negative errno,
// and stores the non-blocking, close-on-exec master in *master_fd.
// If ready is a pipe, the child waits for one byte before exec.
pid_t yen_vt_pty_spawn(int *master_fd, unsigned short cols, unsigned short rows,
                       unsigned short width_px, unsigned short height_px,
                       const char *path, char *const argv[], char *const envp[],
                       const char *cwd, const int ready[2]);

typedef enum {
  YEN_VT_PTY_STAGE_NONE,
  YEN_VT_PTY_STAGE_PREPARE,
  YEN_VT_PTY_STAGE_FORKPTY,
  YEN_VT_PTY_STAGE_MASTER,
} yen_vt_pty_stage;

// Same return value as yen_vt_pty_spawn. A non-null stage receives NONE on success.
pid_t yen_vt_pty_spawn_with_stage(int *master_fd, unsigned short cols, unsigned short rows,
                                 unsigned short width_px, unsigned short height_px,
                                 const char *path, char *const argv[], char *const envp[],
                                 const char *cwd, const int ready[2], yen_vt_pty_stage *stage);

// Open the child's side of the pty, close-on-exec and never as a controlling
// terminal. Returns the descriptor or -1.
int yen_vt_pty_open_child_side(int master_fd);

// Tell the kernel, and so the child, the new window size. Returns 0 or -1.
int yen_vt_pty_resize(int master_fd, unsigned short cols, unsigned short rows,
                      unsigned short width_px, unsigned short height_px);

// The foreground process group of the pty, or -1.
pid_t yen_vt_pty_foreground(int master_fd);

#endif
