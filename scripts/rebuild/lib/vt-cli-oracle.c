// The host app's start, reduced to its `+action` path (yen-app/inherited/macos/Sources/App/main.swift).
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>
#include <yen.h>

// Ends each step of a case with keys, in the case and in the output.
#define STEP '\x1e'
// Starts a step after which the program draws nothing.
#define SILENT '\x1d'

static void copy_out(const char *bytes, ssize_t count) {
  if (write(STDOUT_FILENO, bytes, (size_t)count) != count) _exit(201);
}

// Copies what the terminal gets until `end` arrives and then nothing for a moment.
static void copy_until(int terminal, const char *end, int patience) {
  char bytes[1 << 16];
  size_t kept = 0;
  int wait = patience;
  struct pollfd input = {.fd = terminal, .events = POLLIN};
  while (poll(&input, 1, wait) > 0) {
    ssize_t count = read(terminal, bytes + kept, sizeof bytes - kept - 1);
    if (count <= 0) return;
    copy_out(bytes + kept, count);
    kept += (size_t)count;
    bytes[kept] = 0;
    if (strstr(bytes, end)) wait = 150;
    if (kept > sizeof bytes / 2) {
      memmove(bytes, bytes + kept - 32, 32);
      kept = 32;
    }
  }
}

// Sends each step of keys after the frame of the one before it.
static void send_steps(int terminal, char *steps) {
  // The program asks for the device attributes last and draws after the answer.
  copy_until(terminal, "\x1b[c", 20000);
  char mark = STEP;
  for (char *next; steps; steps = next) {
    next = strchr(steps, STEP);
    if (next) *next++ = 0;
    int silent = *steps == SILENT;
    copy_out(&mark, 1);
    if (write(terminal, steps + silent, strlen(steps + silent)) < 0) _exit(201);
    copy_until(terminal, "\x1b[?2026l", silent ? 500 : 20000);
  }
}

// Runs the rest of the program on a terminal of this many columns and copies what it prints.
static void run_on_terminal(const char *columns) {
  const char *rows = getenv("ORACLE_ROWS");
  struct winsize size = {.ws_row = rows ? (unsigned short)atoi(rows) : 60, .ws_col = (unsigned short)atoi(columns)};
  int terminal;
  pid_t child = forkpty(&terminal, NULL, NULL, &size);
  if (child == 0) return;
  if (child < 0) _exit(201);
  char *steps = getenv("ORACLE_STEPS");
  if (steps) send_steps(terminal, steps);
  char bytes[4096];
  ssize_t count;
  while ((count = read(terminal, bytes, sizeof bytes)) > 0) copy_out(bytes, count);
  int status;
  if (waitpid(child, &status, 0) != child || !WIFEXITED(status)) _exit(201);
  _exit(WEXITSTATUS(status));
}

int main(int argc, char **argv) {
  const char *columns = getenv("ORACLE_COLUMNS");
  if (columns) run_on_terminal(columns);
  if (yen_init((uintptr_t)argc, argv) != 0) {
    fputs("YEN failed to initialize! If you're executing YEN from the command line\n"
          "then this is usually because an invalid action or multiple actions were specified.\n"
          "Actions start with the `+` character.\n\n"
          "View all available actions by running `yen +help`.\n",
          stderr);
    return 1;
  }
  yen_cli_try_action();
  // No action, so the app would open its window.
  return 200;
}
