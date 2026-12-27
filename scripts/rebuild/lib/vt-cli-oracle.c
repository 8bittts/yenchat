// The host app's start, reduced to its `+action` path (yen-app/inherited/macos/Sources/App/main.swift).
#include <stdio.h>
#include <stdlib.h>
#include <sys/ioctl.h>
#include <sys/wait.h>
#include <unistd.h>
#include <util.h>
#include <yen.h>

// Runs the rest of the program on a terminal of this many columns and copies what it prints.
static void run_on_terminal(const char *columns) {
  struct winsize size = {.ws_row = 60, .ws_col = (unsigned short)atoi(columns)};
  int terminal;
  pid_t child = forkpty(&terminal, NULL, NULL, &size);
  if (child == 0) return;
  if (child < 0) _exit(201);
  char bytes[4096];
  ssize_t count;
  while ((count = read(terminal, bytes, sizeof bytes)) > 0)
    if (write(STDOUT_FILENO, bytes, (size_t)count) != count) _exit(201);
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
