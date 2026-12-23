// Test-only helpers for the Kitty shared memory medium. Only the test target
// links this; the package product never does.
#include "yen_vt_test_support.h"

#include <errno.h>
#include <fcntl.h>
#include <stdio.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

static int setup_error(const char *operation) {
    int code = errno;
    fprintf(stderr, "VT shared memory %s failed (errno %d)\n", operation, code);
    return -code;
}

int yen_vt_test_shm_create(const char *name, const void *bytes, size_t len) {
    int fd = shm_open(name, O_CREAT | O_EXCL | O_RDWR, 0600);
    if (fd < 0) return setup_error("shm_open");
    int rc = 0;
    if (ftruncate(fd, (off_t)len) != 0) {
        rc = setup_error("ftruncate");
    } else {
        void *map = mmap(NULL, len, PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
        if (map == MAP_FAILED) {
            rc = setup_error("mmap");
        } else {
            memcpy(map, bytes, len);
            munmap(map, len);
        }
    }
    close(fd);
    if (rc != 0) shm_unlink(name);
    return rc;
}

int yen_vt_test_shm_exists(const char *name) {
    int fd = shm_open(name, O_RDONLY);
    if (fd >= 0) {
        close(fd);
        return 1;
    }
    return errno == ENOENT ? 0 : -errno;
}

int yen_vt_test_shm_unlink(const char *name) {
    return shm_unlink(name) == 0 ? 0 : -errno;
}
