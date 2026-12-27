// The host app's start, reduced to its `+action` path (yen-app/inherited/macos/Sources/App/main.swift).
#include <stdio.h>
#include <yen.h>

int main(int argc, char **argv) {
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
