#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/// Translates a complete GLSL 4.30 fragment shader into Metal source whose entry point is `main0`.
/// Returns that source, or the compiler's messages when `*translated` is false. The caller frees the text.
/// It recurses up to once per token of the 262144 that it accepts, so call it on a thread with a 512 MiB stack.
__attribute__((visibility("default"))) char *_Nullable yen_shader_translate(
    const char *_Nonnull glsl, bool *_Nonnull translated);

#ifdef __cplusplus
}
#endif
