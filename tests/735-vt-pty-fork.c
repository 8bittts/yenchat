// Starts children while other threads change classes and read the locale. With the sanitizer,
// a fork that takes the locks of those libraries waits for ever.
#include "yen_vt_pty.h"
#include <objc/runtime.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>
#include <xlocale.h>

enum { children = 50 };

static void *classes(void *type) {
    char name[64];
    for (unsigned i = 0;; i++) {
        snprintf(name, sizeof name, "m%p%u", type, i);
        class_addMethod((Class)type, sel_registerName(name), (IMP)classes, "v@:");
    }
}

static void *locales(void *unused) {
    for (;;) (void)localeconv_l(LC_GLOBAL_LOCALE);
    return unused;
}

int main(void) {
    pthread_t thread;
    for (int i = 0; i < 4; i++) {
        char name[16];
        snprintf(name, sizeof name, "C%d", i);
        Class type = objc_allocateClassPair(objc_getClass("NSObject"), name, 0);
        if (pthread_create(&thread, NULL, classes, type)) return 1;
    }
    if (pthread_create(&thread, NULL, locales, NULL)) return 1;
    char *args[] = {"/bin/test", "-t", "0", NULL};
    char *env[] = {NULL};
    int good = 0;
    for (int i = 0; i < children; i++) {
        int master, status;
        pid_t child = yen_vt_pty_spawn(&master, 80, 24, 0, 0, args[0], args, env, NULL, NULL);
        if (child <= 0 || waitpid(child, &status, 0) != child) return 2;
        good += WIFEXITED(status) && WEXITSTATUS(status) == 0;
        close(master);
    }
    printf("started %d of %d on a terminal\n", good, children);
    fflush(stdout);
    _exit(good == children ? 0 : 3);
}
