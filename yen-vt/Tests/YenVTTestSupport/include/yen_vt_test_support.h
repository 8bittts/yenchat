// Test-only helpers Swift cannot call directly: shm_open is variadic.
#ifndef YEN_VT_TEST_SUPPORT_H
#define YEN_VT_TEST_SUPPORT_H

#include <stddef.h>

/// Create a POSIX shared memory object `name` holding `len` bytes of
/// `bytes`, as a Kitty client does for the t=s medium. 0 or -errno.
int yen_vt_test_shm_create(const char *name, const void *bytes, size_t len);

/// 1 when the object exists, 0 when it does not, or -errno.
int yen_vt_test_shm_exists(const char *name);

/// Remove the object; 0 or -errno.
int yen_vt_test_shm_unlink(const char *name);

#endif
