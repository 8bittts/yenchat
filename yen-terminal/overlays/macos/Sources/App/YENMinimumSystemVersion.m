// What must happen before main: the macOS check, and in the app the removal of
// an inherited session marker.
//
// Launch Services checks Info.plist. Direct execution enters through dyld instead.
#import <Foundation/Foundation.h>
#include <AvailabilityMacros.h>
#include <stdio.h>
#include <stdlib.h>

__attribute__((constructor))
static void requireSupportedMacOS(void) {
    @autoreleasepool {
        const NSInteger target = MAC_OS_X_VERSION_MIN_REQUIRED;
        const NSOperatingSystemVersion minimum = {target / 10000, target / 100 % 100, target % 100};
        if (![NSProcessInfo.processInfo isOperatingSystemAtLeastVersion:minimum]) {
            fprintf(stderr, "YEN requires macOS %ld.%ld or later.\n", (long)minimum.majorVersion, (long)minimum.minorVersion);
            exit(EXIT_FAILURE);
        }
    }
}

#ifndef YEN_HELPER
// The engine starts every pane from this process's environment, which yen_init
// reads, and runs a marked pane inside the session the marker names. Only
// PersistentSessions.prepare marks a pane, in the pane's own variables, so a
// marker the app was started with would put a pane with an explicit command into
// a session that is not its own. zmx puts ZMX_SESSION_PREFIX in front of every
// session name, and the app finds and ends a session by its pane's UUID alone.
// The thumbnail helpers start no pane.
void YENRemoveInheritedSessionMarkers(void);

__attribute__((constructor))
void YENRemoveInheritedSessionMarkers(void) {
    unsetenv("YEN_PERSISTENT_SESSION");
    unsetenv("YEN_PERSISTENT_SESSION_ZMX");
    unsetenv("ZMX_SESSION_PREFIX");
}
#endif
