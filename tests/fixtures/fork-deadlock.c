// Forks while other threads change Objective-C classes. Under the thread sanitizer
// the fork then waits for the runtime lock of a thread that waits for the sanitizer.
#include <objc/runtime.h>
#include <pthread.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static void *work(void *type) {
  char name[64];
  for (unsigned i = 0;; i++) {
    snprintf(name, sizeof name, "m%p%u", type, i);
    class_addMethod((Class)type, sel_registerName(name), (IMP)work, "v@:");
  }
}

int main(void) {
  for (int i = 0; i < 4; i++) {
    char name[8];
    snprintf(name, sizeof name, "C%d", i);
    pthread_t thread;
    pthread_create(&thread, NULL, work, objc_allocateClassPair(objc_getClass("NSObject"), name, 0));
  }
  for (int i = 0; i < 300; i++) {
    pid_t child = fork();
    if (child == 0) _exit(0);
    waitpid(child, NULL, 0);
  }
  _exit(0);
}
