#pragma once

const char * _Nullable yen_vt_probe(void);

#ifdef __OBJC__
#import <AppKit/AppKit.h>

NS_ASSUME_NONNULL_BEGIN

NS_SWIFT_UI_ACTOR
@protocol YENVTDebugPaneV1 <NSObject>
@property(nonatomic, readonly, nullable) NSView *view;
@property(nonatomic, readonly) pid_t childPID;
@property(nonatomic, readonly) uint16_t columns;
@property(nonatomic, readonly) uint16_t rows;
@property(nonatomic, readonly, nullable) NSString *screenText;
@property(nonatomic, readonly) BOOL processExited;
@property(nonatomic, readonly, nullable) NSNumber *exitCode;
@property(nonatomic, readonly, nullable) NSNumber *exitSignal;
// Uses terminal paste semantics. Returns NO when confirmation is required.
- (BOOL)pasteText:(NSString *)text;
// Registers one main-queue delivery, including after completion. Capture the pane weakly.
// Success means exit, output end and the worker's matching close result. Descriptor cleanup is asynchronous.
- (void)whenClosed:(void (^)(BOOL success, NSNumber * _Nullable code, NSNumber * _Nullable signal))handler
    NS_SWIFT_NAME(whenClosed(_:));
- (BOOL)resizeColumns:(uint16_t)columns rows:(uint16_t)rows NS_SWIFT_NAME(resize(columns:rows:));
- (void)closePane;
@end

NS_SWIFT_UI_ACTOR
@protocol YENVTDebugPaneV2 <YENVTDebugPaneV1>
// Register before mounting the view. The handler must not retain the pane.
- (void)manageFocusOnError:(void (^)(void))report NS_SWIFT_NAME(manageFocus(onError:));
- (void)updateFocus:(BOOL)active;
@end

NS_SWIFT_UI_ACTOR
@protocol YENVTManagedKeys <NSObject>
- (BOOL)ownsCommandKey:(uint16_t)code NS_SWIFT_NAME(ownsCommandKey(_:));
- (void)forgetKey:(uint16_t)code NS_SWIFT_NAME(forgetKey(_:));
- (void)forgetAllKeys;
@end

typedef struct {
    double widthPoints, heightPoints;
    double topPoints, leftPoints, bottomPoints, rightPoints;
    double fontPoints;
    uint32_t backingScale;
    const uint8_t * _Nonnull fontBytes;
    size_t fontLength;
} YENVTPhysicalLaunchV2;

// Arguments exclude argv[0]. Pass the bundle's Resources/yen directory.
// A null physical request selects the point defaults. Font bytes are borrowed for this call.
// Set needsLayout to 1 only for an otherwise valid request awaiting room for a whole cell.
// That result returns nil without spawning. Set needsLayout to 0 in every other case.
NS_SWIFT_UI_ACTOR
id<YENVTDebugPaneV2> _Nullable yen_vt_make_pane_v2(
    NSString *executable, NSArray<NSString *> *arguments, NSDictionary<NSString *, NSString *> *environment,
    NSString *workingDirectory, NSString *resourcesDirectory, NSString *appVersion,
    const YENVTPhysicalLaunchV2 * _Nullable physical, uint8_t * _Nonnull needsLayout) NS_RETURNS_RETAINED;

NS_ASSUME_NONNULL_END
#endif
