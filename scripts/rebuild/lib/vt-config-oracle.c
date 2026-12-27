// The engine's answer for one configuration: its errors and C values in the file ANSWER, then its own
// +show-config on standard output. Run it only with a private home; vt-config-oracle.ts sets one.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <yen.h>

static const char *const NUMBERS[] = {
    "notify-on-command-finish-after", "resize-overlay-duration", "undo-timeout",
    "quit-after-last-window-closed-delay", "font-synthetic-style", "font-shaping-break",
    "freetype-load-flags", "scroll-to-bottom", "split-preserve-zoom",
    "notify-on-command-finish-action", "shell-integration-features",
    "vt-xt-checksum-extension", "bell-features", "app-notifications", "config-default-files",
};

int main(int argc, char **argv) {
  const char *path = getenv("CASE");
  FILE *answer = fopen(getenv("ANSWER"), "w");
  if (!answer || argc < 2) return 64;
  if (yen_init((uintptr_t)argc, argv) != 0) return 65;
  yen_config_t config = yen_config_new();
  if (path) yen_config_load_file(config, path);
  else yen_config_load_default_files(config);
  yen_config_load_recursive_files(config);
  yen_config_finalize(config);
  for (size_t i = 0; i < sizeof(NUMBERS) / sizeof(*NUMBERS); i++) {
    uint64_t value = 0;
    if (yen_config_get(config, &value, NUMBERS[i], strlen(NUMBERS[i])))
      fprintf(answer, "%s = %llu\n", NUMBERS[i], value);
  }
  int16_t blur = 0;
  yen_config_get(config, &blur, "background-blur", strlen("background-blur"));
  fprintf(answer, "background-blur = %d\n", blur);
  uint32_t count = yen_config_diagnostics_count(config);
  for (uint32_t i = 0; i < count; i++)
    fprintf(answer, "! %s\n", yen_config_get_diagnostic(config, i).message);
  yen_config_free(config);
  fprintf(answer, "done\n");
  fclose(answer);
  yen_cli_try_action();
  return 66;
}
