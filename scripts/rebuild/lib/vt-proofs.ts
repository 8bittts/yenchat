/**
 * The tests behind each `works` row of the 2 tables.
 * They together lead from the setting or action to what a person or a program sees, not only to its arrival in the app.
 */
export interface Proof {
	/** `File.function`, without the extension of the Swift test file. */
	tests: string[];
	names: string[];
}

const effect = (tests: string, names: string): Proof => ({
	tests: tests.split(" "),
	names: names.split(" "),
});

const PANE_VALUE = "HostSettingsTests.aPaneGetsEverySettingItUses";
const INPUT_VALUE =
	"HostSettingsTests.aPaneGetsEveryPointerSelectionAndLinkSetting";
const PAINT_VALUE =
	"HostPolicySettingsTests.aPanePaintsWithTheConfiguredValuesAndWithEachReload";
const WINDOW_REQUEST =
	"HostKeyTests.eachWindowActionReachesTheAppAndReturnsItsAnswer";
const APP_REQUEST = "HostKeyTests.appAndCloseActionsAlwaysCountAsPerformed";

const FONT_PROOFS = [
	effect(
		"HostFontSettingsTests.eachStyleComesFromTheUsersFamily",
		"font-family",
	),
	effect(
		"HostFontSettingsTests.oneStyleCanHaveItsOwnFamily",
		"font-family-bold font-family-italic font-family-bold-italic",
	),
	effect(
		"HostFontSettingsTests.aStyleNameChoosesTheFace",
		"font-style font-style-bold font-style-italic font-style-bold-italic",
	),
	effect(
		"HostFontSettingsTests.aMissingStyleIsMadeFromTheRegularFace",
		"font-synthetic-style",
	),
	effect("HostFontSettingsTests.aFeatureAppliesToTheUsersText", "font-feature"),
	effect(
		"HostSettingsTests.aReloadFitsTheGridToANewFontSizeAndPadding",
		"font-size",
	),
	effect(
		"HostFontSettingsTests.axisValuesApplyToTheUsersFamily",
		"font-variation font-variation-bold font-variation-italic font-variation-bold-italic",
	),
	effect(
		"HostFontSettingsTests.theUserChoosesAFamilyForSomeCharacters",
		"font-codepoint-map",
	),
	effect(
		"HostFontSettingsTests.thickTextHasTheStrengthOfTheUser",
		"font-thicken font-thicken-strength",
	),
	effect("HostFontSettingsTests.theCursorCutsALigature", "font-shaping-break"),
	effect(
		"HostFontSettingsTests.anAdjustedCellChangesTheGrid",
		"adjust-cell-width adjust-cell-height",
	),
	effect(
		"HostFontSettingsTests.eachAdjustedLineMovesOnlyItself",
		"adjust-font-baseline adjust-underline-position adjust-underline-thickness adjust-strikethrough-position adjust-strikethrough-thickness adjust-overline-position adjust-overline-thickness adjust-box-thickness adjust-icon-height",
	),
	effect(
		"HostFontSettingsTests.theCursorHasTheSizeOfTheUser",
		"adjust-cursor-thickness adjust-cursor-height",
	),
];

const PANE_PROOFS = [
	effect(
		"HostProgramSettingsTests.aFamilyTakesTheWidthOfItsMethod",
		"grapheme-width-method",
	),
	effect(
		"HostProgramSettingsTests.anIdlePaneCompressesItsHistoryWhenAllowed",
		"scrollback-compression",
	),
	effect(
		"HostProgramSettingsTests.aLargeClipboardWriteFails",
		"clipboard-write-limit-bytes",
	),
	effect(
		"HostProgramSettingsTests.aTitleIsReportedOnlyWhenAllowed",
		"title-report",
	),
	effect(
		"HostProgramSettingsTests.colorRepliesTakeTheConfiguredForm",
		"osc-color-report-format",
	),
	effect(
		"HostProgramSettingsTests.checksumsFollowTheirSettings",
		"vt-xt-checksum-report vt-xt-checksum-extension",
	),
	effect(
		"HostSettingsTests.eachAppearanceUsesItsOwnThemeUnderTheSameUserSettings HostSettingsTests.anAppearanceChangeUsesTheOtherThemeAndTellsTheProgram",
		"theme",
	),
	effect(
		"HostSettingsTests.eachAppearanceUsesItsOwnThemeUnderTheSameUserSettings",
		"config-file",
	),
	effect(
		"ConfigurationRootsTests.vtArgumentsCanLeaveOutTheDefaultFiles",
		"config-default-files",
	),
	effect(
		"HostSettingsTests.aReloadChangesTheColorsAndCursorOfALivePane",
		"background foreground palette cursor-color cursor-style cursor-style-blink",
	),
	effect(
		`${PANE_VALUE} HostSettingsTests.selectionAndCursorColorsFollowTheirRoles`,
		"selection-foreground selection-background cursor-text",
	),
	effect(
		"HostSettingsTests.aGeneratedPaletteKeepsOnlyTheConfiguredColors",
		"palette-generate",
	),
	effect(
		"HostSettingsTests.aHarmoniousPaletteOfALightThemeStartsAtTheBackground",
		"palette-harmonious",
	),
	effect(
		"HostSettingsTests.typingKeepsTheSelectionWhenSet",
		"selection-clear-on-typing",
	),
	effect(
		`${INPUT_VALUE} HostActionTests.aCopyFollowsItsSettings`,
		"selection-clear-on-copy clipboard-trim-trailing-spaces",
	),
	effect(
		`${INPUT_VALUE} HostActionTests.aCopyReplacesItsCodepointsInEachFormat`,
		"clipboard-codepoint-map",
	),
	effect(
		`${INPUT_VALUE} HostActionTests.newRowsAreShownOnlyWithTheirSetting`,
		"scroll-to-bottom",
	),
	effect(
		`${INPUT_VALUE} HostKeyTests.aProgramLocksTheKeyboardOnlyWhenAllowed`,
		"vt-kam-allowed",
	),
	effect(
		"HostShellTests.theConfiguredModeReplacesTheDetection",
		"shell-integration",
	),
	effect(
		"HostShellTests.theConfiguredFeaturesReachTheShell",
		"shell-integration-features",
	),
	effect(
		`${INPUT_VALUE} PanePointerTests.theWordCharactersAreASetting`,
		"selection-word-chars",
	),
	effect(
		`${INPUT_VALUE} PanePointerTests.theClickIntervalIsASetting`,
		"click-repeat-interval",
	),
	effect(
		`${INPUT_VALUE} PromptClickTests.otherClicksSendNothing`,
		"cursor-click-to-move",
	),
	effect(
		`${INPUT_VALUE} HostPointerTests.typingHidesThePointerWhenSet`,
		"mouse-hide-while-typing",
	),
	effect(
		"HostSettingsTests.everyChoiceOfAPointerSettingReachesThePane PanePointerTests.shiftReachesTheProgramAsTheSettingAndTheProgramAgree",
		"mouse-shift-capture",
	),
	effect(
		"HostSettingsTests.aReloadChangesTheKeysAndThePointerOfALivePane PanePointerTests.aProgramGetsNothingWhenReportingIsOff",
		"mouse-reporting",
	),
	effect(
		`${INPUT_VALUE} HostPointerTests.theWheelFollowsItsMultipliers`,
		"mouse-scroll-multiplier",
	),
	effect(
		"HostSettingsTests.everyChoiceOfAPointerSettingReachesThePane HostActionTests.copyOnSelectFollowsItsSetting",
		"copy-on-select",
	),
	effect(
		"HostSettingsTests.everyChoiceOfAPointerSettingReachesThePane HostPointerTests.theRightButtonLeavesTheMenuToTheAppUnlessSetOtherwise",
		"right-click-action",
	),
	effect(
		"HostSettingsTests.everyChoiceOfAPointerSettingReachesThePane HostPointerTests.theMiddleButtonPastesFromItsClipboard",
		"middle-click-action",
	),
	effect("HostLinkTests.aLinkIsShownWhileCommandIsDownOverIt", "link"),
	effect(
		`${INPUT_VALUE} HostLinkTests.theSettingsTurnLinksAndTheirPreviewsOff`,
		"link-url link-osc8 link-previews",
	),
	effect(
		"HostLaunchSettingsTests.aNewPaneStartsAsConfigured",
		"command env input term working-directory",
	),
	effect(
		"HostLaunchSettingsTests.theInitialCommandRunsInTheFirstPaneOnly",
		"initial-command",
	),
	effect(
		"HostPolicySettingsTests.aReloadChangesTheAnswerToAnEnquiry",
		"enquiry-response",
	),
	effect(
		`${PANE_VALUE} HostExitTests.waitAfterCommandKeepsAShellThatEnded`,
		"wait-after-command",
	),
	effect(
		`${PANE_VALUE} HostExitTests.aShellThatEndsAtOnceStaysUntilAKeyThatTypes`,
		"abnormal-command-exit-runtime",
	),
	effect(
		"HostSettingsTests.theHistoryEndsAtItsLimit",
		"scrollback-limit-bytes scrollback-limit-lines",
	),
	effect(
		"HostSettingsTests.withoutImageStorageAProgramGetsNoAnswerAboutImages",
		"image-storage-limit",
	),
	effect(
		"HostKeyTests.aBoundKeyRunsItsActionAndTheProgramGetsNeitherItsPressNorItsRelease",
		"keybind",
	),
	effect(
		"HostKeyTests.aRemappedModifierIsUsedForTheBindingAndForTheProgram",
		"key-remap",
	),
	effect(
		`${PANE_VALUE} HostKeyTests.optionAsAltTakesOptionFromTheLayoutOnItsSideOnly`,
		"macos-option-as-alt",
	),
	effect(
		`${PANE_VALUE} HostSettingsTests.aReloadFitsTheGridToANewFontSizeAndPadding`,
		"window-padding-x window-padding-y",
	),
	effect(
		`${PANE_VALUE} HostSettingsTests.extraSpaceIsBalancedAsConfigured`,
		"window-padding-balance",
	),
	effect(
		"HostPolicySettingsTests.aWindowOpensWithTheConfiguredGrid",
		"window-width window-height",
	),
	effect(
		"HostPolicySettingsTests.aReloadChangesWhatAProgramMayDoWithTheClipboard",
		"clipboard-read clipboard-write",
	),
	effect(
		"HostPolicySettingsTests.aPasteAsksOnlyWhenConfigured",
		"clipboard-paste-protection clipboard-paste-bracketed-safe",
	),
	effect(
		"HostPolicySettingsTests.closingAsksAsConfigured",
		"confirm-close-surface",
	),
	effect(
		"HostPolicySettingsTests.aReloadChangesWhatAProgramMayDo",
		"desktop-notifications vt-window-resize-allowed",
	),
	effect("HostSettingsTests.aConfiguredTitleHidesTheTitlesOfPrograms", "title"),
	effect(
		"DirectSurfaceTests.aNewPaneTakesTheFolderOnlyWhenItsSettingSaysSo",
		"window-inherit-working-directory tab-inherit-working-directory split-inherit-working-directory",
	),
	effect(
		"DirectSurfaceTests.workForEveryPaneReachesEachAndANewPaneTakesTheFontSize",
		"window-inherit-font-size",
	),
	effect(
		"HostEffectsTests.theImageAndItsSettingsReachThePane BackgroundImageTests.fitPositionRepeatAndOpacityMatchTheEngine",
		"background-image background-image-opacity background-image-position background-image-fit background-image-repeat",
	),
	effect(
		"HostEffectsTests.theShadersReachThePaneInTheirOrder CustomShaderPassTests.eachShaderReadsTheOneBeforeIt",
		"custom-shader",
	),
	effect(
		"HostEffectsTests.theShadersReachThePaneInTheirOrder CustomShaderPassTests.animationFollowsTheSettingAndTheFocus",
		"custom-shader-animation",
	),
	effect(
		`${PAINT_VALUE} ColorBlendingTests.linearBlendingMixesLight ColorBlendingTests.correctedLinearTextLooksLikeNativeText`,
		"alpha-blending",
	),
	effect(
		`${PAINT_VALUE} PaintSettingsTests.textBelowTheMinimumContrastBecomesBlackOrWhite`,
		"minimum-contrast",
	),
	effect(
		`${PAINT_VALUE} PaintSettingsTests.cursorTakesItsOpacityWhileFocused`,
		"cursor-opacity",
	),
	effect(
		`${PAINT_VALUE} BackgroundOpacityTests.onlyTheDefaultBackgroundIsTranslucent`,
		"background-opacity",
	),
	effect(
		`${PAINT_VALUE} BackgroundOpacityTests.chosenColorsCanBeTranslucentToo`,
		"background-opacity-cells",
	),
	effect(
		`${PAINT_VALUE} PaintSettingsTests.matchesTakeConfiguredColorsAndCellRoles`,
		"search-foreground search-background search-selected-foreground search-selected-background",
	),
	effect(
		`${PAINT_VALUE} PanePaddingTests.extendedPaddingHasTheColorOfTheNearestCell`,
		"window-padding-color",
	),
	effect(
		`${PAINT_VALUE} ColorBlendingTests.configuredColorsAreDisplayP3Values`,
		"window-colorspace",
	),
	effect(
		`${PAINT_VALUE} PaintSettingsTests.boldColorReplacesDefaultTextAndBrightensThePalette`,
		"bold-color",
	),
	effect(
		`${PAINT_VALUE} PaintSettingsTests.faintTextHasTheConfiguredOpacity`,
		"faint-opacity",
	),
];

const APP_PROOFS = [
	effect(
		"PaneSurfaceTests.onlyAPaneWithVsyncWaitsForTheDisplay",
		"window-vsync",
	),
	effect(
		"WindowBlurTests.windowBlurCallsTheWindowServerAsTheEngine",
		"background-blur",
	),
	effect(
		"TerminalCommandPalettePresentationTests.aRowTheUserAddsForTheSameActionStays",
		"command-palette-entry",
	),
	effect(
		"IntentPermissionTests.deniedShortcutsLearnNothingFromAQuery",
		"macos-shortcuts",
	),
	effect(
		"ConfigTests.theQuickTerminalTakesItsConfiguredPartOfTheDisplay",
		"quick-terminal-size",
	),
	effect(
		"DirectWindowTests.aWindowOpensAtItsConfiguredPlace NSScreenTests.aWindowPositionCountsFromTheTopLeftOfItsDisplay",
		"window-position-x window-position-y",
	),
	effect(
		"DirectWindowTests.anUnfocusedPaneIsVeiled",
		"unfocused-split-opacity unfocused-split-fill",
	),
	effect(
		"DirectWindowTests.theLineBetweenPanesHasItsColor",
		"split-divider-color",
	),
	effect("DirectWindowTests.aZoomedPaneFillsTheWindow", "split-preserve-zoom"),
	effect(
		"DirectWindowTests.thePointerTakesTheKeysWhenItsSettingSaysSo",
		"focus-follows-mouse",
	),
	effect(
		"DirectWindowTests.aNewTabOpensWhereItsSettingSays",
		"window-new-tab-position",
	),
	effect(
		"DirectWindowTests.aClosedTabGivesTheKeysToItsNeighbor",
		"window-close-tab-focus",
	),
	effect("DirectWindowTests.theTitleTakesItsFont", "window-title-font-family"),
	effect(
		"DirectWindowTests.theWindowTakesItsTheme DirectWindowTests.aTitleBarInTheBackgroundColorTakesItsTheme",
		"window-theme",
	),
	effect(
		"DirectWindowTests.aFinishedCommandNotifiesAsItsSettingsSay",
		"notify-on-command-finish notify-on-command-finish-action notify-on-command-finish-after",
	),
	effect("DirectWindowTests.theScrollBarFollowsItsSetting", "scrollbar"),
	effect(
		"DirectWindowTests.aWindowOpensAtTheSizeOfTheScreenWhenMaximized",
		"maximize",
	),
	effect("DirectWindowTests.aWindowOpensInFullScreen", "fullscreen"),
	effect(
		"DirectWindowTests.theFullscreenActionTakesTheConfiguredKind",
		"macos-non-native-fullscreen",
	),
	effect(
		"DirectWindowTests.aWindowWithoutDecorationHasNoTitleBarAndNoTabs",
		"window-decoration",
	),
	effect(
		"DirectWindowTests.windowsAreSavedAsTheirSettingSays",
		"window-save-state",
	),
	effect(
		"DirectWindowTests.shadowIconAndStepsFollowTheirSettings",
		"window-step-resize macos-titlebar-proxy-icon macos-window-shadow",
	),
	effect(
		"DirectWindowTests.theTitleBarHasItsStyleAndButtons",
		"macos-titlebar-style macos-window-buttons",
	),
	effect("DirectWindowTests.theDragHandleFollowsItsSetting", "drag-handle"),
	effect(
		"DirectWindowTests.theSizeShowsWhereAndAsLongAsItsSettingsSay",
		"resize-overlay resize-overlay-position resize-overlay-duration",
	),
	effect(
		"DirectWindowTests.theAppStartsAndEndsAsItsSettingsSay",
		"quit-after-last-window-closed initial-window",
	),
	effect(
		"DirectWindowTests.aClosedPaneComesBackUntilItsTimeIsOver",
		"undo-timeout",
	),
	effect(
		"DirectWindowTests.theQuickTerminalOpensWhereAndHowItsSettingsSay DirectWindowTests.eachQuickTerminalPositionIsAtItsEdge",
		"quick-terminal-position",
	),
	effect(
		"DirectWindowTests.theQuickTerminalOpensWhereAndHowItsSettingsSay",
		"quick-terminal-animation-duration quick-terminal-autohide quick-terminal-space-behavior",
	),
	effect(
		"DirectWindowTests.theBellShowsInTheTitleAndAtTheBorder DirectWindowTests.theBellPlaysItsSoundAtItsVolume",
		"bell-features",
	),
	effect(
		"DirectWindowTests.theBellPlaysItsSoundAtItsVolume",
		"bell-audio-path bell-audio-volume",
	),
	effect(
		"DirectWindowTests.aFolderDroppedOnTheDockOpensAsItsSettingSays",
		"macos-dock-drop-behavior",
	),
	effect("DirectWindowTests.theDockIconFollowsItsSetting", "macos-hidden"),
	effect("DirectWindowTests.scriptsRunOnlyWhenAllowed", "macos-applescript"),
	effect("DirectWindowTests.progressIsABarAtTheTop", "progress-style"),
	effect("DirectWindowTests.updateChecksFollowTheirSetting", "auto-update"),
	effect(
		"DirectWindowTests.theQuickTerminalOpensOnTheDisplayOfItsSetting",
		"quick-terminal-screen",
	),
	effect(
		"HostEventTests.aPasswordPromptReportsItsStartAndEnd DirectWindowTests.aPasswordPromptSecuresTheKeysWhenItsSettingSaysSo",
		"macos-auto-secure-input",
	),
	effect(
		"DirectWindowTests.aShieldShowsSecureInputWhenItsSettingSaysSo",
		"macos-secure-input-indication",
	),
];

export const KEY_PROOFS = [...FONT_PROOFS, ...PANE_PROOFS, ...APP_PROOFS];

export const ACTION_PROOFS = [
	effect("CrashActionTests.theNamedThreadEndsTheApp", "crash"),
	effect("HostKeyTests.anIgnoredKeyIsNeitherSentNorUsed", "ignore"),
	effect(
		"BindingTableTests.outerBindingLeaderReplacementAndUnbindRespectSiblings",
		"unbind",
	),
	effect(
		"HostActionTests.sequencesAndTextReachTheProgramAsWritten",
		"csi esc text",
	),
	effect("HostActionTests.resetClearsTheTerminal", "reset"),
	effect(
		"HostActionTests.clearKeepsTheRowsFromTheCursorDown HostActionTests.clearAtAPromptEmptiesTheScreenAndAsksTheShellToRedraw",
		"clear_screen",
	),
	effect(
		"HostActionTests.aCopyHasEachRepresentationOfItsFormat",
		"copy_to_clipboard",
	),
	effect(
		"HostActionTests.aPasteAnswersWhetherTheAppStartedIt DirectSurfaceTests.theAppsClipboardsAnswerAPane",
		"paste_from_clipboard paste_from_selection",
	),
	effect(
		"HostLinkTests.theLinkUnderThePointerIsCopied",
		"copy_url_to_clipboard",
	),
	effect(
		"HostActionTests.theFontSizeChangesWithinTheEngineLimitsAndGoesBack",
		"increase_font_size decrease_font_size reset_font_size set_font_size",
	),
	effect(
		"HostActionTests.aSearchStartsEmptyOrWithTheSelection DirectSurfaceTests.eventsReachThePropertiesAndNotificationsTheAppWatches",
		"search_selection start_search",
	),
	effect(
		"HostActionTests.theSearchActionsAnswerWhetherASearchRuns",
		"search navigate_search end_search",
	),
	effect("HostActionTests.selectAllCopiesToBothClipboards", "select_all"),
	effect(
		"HostActionTests.theViewportMovesByRowsPagesAndPrompts",
		"scroll_to_top scroll_to_bottom scroll_to_row scroll_page_up scroll_page_down scroll_page_fractional scroll_page_lines jump_to_prompt",
	),
	effect(
		"HostActionTests.theSelectionIsShownAdjustedAndLeftAloneWhenThereIsNone",
		"scroll_to_selection adjust_selection",
	),
	effect(
		"HostActionTests.aWrittenFileIsPrivateAndHoldsItsPartOfTheScreen",
		"write_scrollback_file write_screen_file write_selection_file",
	),
	effect(
		"HostActionTests.aReadOnlyPaneSendsNothingThePersonDoes",
		"toggle_readonly",
	),
	effect("HostActionTests.mouseReportingIsToggled", "toggle_mouse_reporting"),
	effect(
		"HostKeyTests.endKeySequenceSendsTheLeadersAndNotItsOwnKey",
		"end_key_sequence",
	),
	effect(
		"HostKeyTests.aKeyTableAppliesUntilItIsLeft",
		"activate_key_table deactivate_key_table",
	),
	effect(
		"HostKeyTests.aOneShotTableIsLeftBeforeItsActionRuns",
		"activate_key_table_once deactivate_all_key_tables",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aNewSplitOpensBesideItsPaneAndTakesTheKeys`,
		"new_split",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.goToSplitMovesTheKeys`,
		"goto_split",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.resizeMovesTheDividerAndEqualizeBringsItBack`,
		"resize_split equalize_splits",
	),
	effect(
		"DirectSurfaceTests.theInspectorActionShowsAndHidesIt DirectWindowTests.theInspectorActionShowsThePanelsOfADirectPane DirectSurfaceTests.eachInspectorPanelShowsItsValues",
		"inspector",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aZoomedPaneFillsTheWindow`,
		"toggle_split_zoom",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aNewTabOpensWhereItsSettingSays`,
		"new_tab",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.tabActionsSelectAndMoveTabs`,
		"previous_tab next_tab last_tab goto_tab move_tab move_tab_to_new_window",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aClosedTabGivesTheKeysToItsNeighbor DirectWindowTests.closingTabsLeavesTheOthers`,
		"close_tab",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.titlesReachTheWindowAndTheClipboard`,
		"copy_title_to_clipboard set_surface_title set_tab_title",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aSeeThroughWindowTurnsOpaqueAndBack`,
		"toggle_background_opacity",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.theWindowTakesItsTheme`,
		"set_window_theme",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aPromptedTitleReachesTheWindow`,
		"prompt_surface_title prompt_tab_title prompt_window_title",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.windowActionsOpenSelectAndCloseWindows`,
		"goto_window close_window",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.theFrameActionsZoomAndResetTheWindow`,
		"reset_window_size toggle_maximize toggle_window_float_on_top",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.theFullscreenActionTakesTheConfiguredKind`,
		"toggle_fullscreen",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.theCommandPaletteOpensAndCloses`,
		"toggle_command_palette",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.aClosedPaneComesBackUntilItsTimeIsOver`,
		"undo redo",
	),
	effect(
		`${WINDOW_REQUEST} DirectWindowTests.theSecureInputActionTurnsItOnAndOff`,
		"toggle_secure_input",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.windowActionsOpenSelectAndCloseWindows`,
		"new_window close_all_windows",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.theConfigurationFileOpensAndLoadsAgain`,
		"open_config reload_config",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.aClosedPaneComesBackUntilItsTimeIsOver`,
		"close_surface",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.theQuickTerminalOpensWhereAndHowItsSettingsSay`,
		"toggle_quick_terminal",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.hidingAndQuittingAskMacOS`,
		"toggle_visibility quit",
	),
	effect(
		`${APP_REQUEST} DirectWindowTests.theUpdateActionAsksForTheNewestVersion`,
		"check_for_updates",
	),
];
