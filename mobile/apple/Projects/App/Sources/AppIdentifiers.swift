/// Accessibility identifiers of the app scene's elements; each equals the Android test tag of the same element.
enum AppIdentifiers {

    static let overviewTab = "tab.overview"
    static let calendarTab = "tab.calendar"
    static let journalTab = "tab.journal"
    /// Semp's button in the tab bar, which the docked Semp bubble covers; Apple-only until Android has it.
    static let sempTab = "tab.semp"
    /// The gate that shows the wait, the sign-in form, the retry or the app; Apple-only until Android has one.
    static let sessionGate = "app.sessionGate"
    /// The notice that stands in for a screen a later wave builds.
    static let pendingScreen = "app.pending"
    /// The handle that closes the Semp chat; Apple-only until Android has the chat.
    static let sempGrabber = "semp.grabber"
    /// The switch between an event's Podrobnosti and its page at the top of the event's sheet, and the sheet's close
    /// button on its page; Apple-only until Android has the sheet.
    static let eventSheetSwitch = "eventSheet.switch"
    static let eventSheetClose = "eventSheet.close"
    /// The banner above the tabs that tells of changes not on the server yet; Apple-only, like its lines below, until
    /// Android shows the status.
    static let syncStatus = "sync.status"
    /// The line of the banner while the scene is offline.
    static let syncOffline = "sync.status.offline"
    /// The line of the banner while changes the server refused are shown.
    static let syncFailed = "sync.status.failed"
    /// The button that dismisses the refused changes.
    static let syncDismiss = "sync.status.dismiss"
    /// The line's button that opens the refused changes, the sheet that lists them, its close button, and the buttons
    /// of each change that send it once more and that discard it.
    static let syncShowRefused = "sync.status.showRefused"
    static let syncRefused = "sync.refused"
    static let syncRefusedDone = "sync.refused.done"
    static let syncRetry = "sync.refused.retry"
    static let syncDiscard = "sync.refused.discard"
    /// The strip of a pause before opening another app, its close button, and the line that goes on to the app
    /// (disabled while the wait runs and skipping is not allowed); Apple-only, as the Shortcuts automation that
    /// starts a pause is.
    static let pauseChip = "pause.chip"
    static let pauseClose = "pause.chip.close"
    static let pauseOpen = "pause.chip.open"
    /// The line that closes the strip of an app nothing can open once the wait is over.
    static let pauseDone = "pause.chip.done"
    /// The screen that explains how to add an app the catalog does not know, the name it shows, its numbered steps and
    /// its buttons; Apple-only, like the pause.
    static let unknownApp = "unknownApp.screen"
    static let unknownAppName = "unknownApp.name"
    static let unknownAppSteps = "unknownApp.steps"
    static let unknownAppAddShortcut = "unknownApp.addShortcut"
    static let unknownAppOpenShortcuts = "unknownApp.openShortcuts"
    static let unknownAppClose = "unknownApp.close"
    /// The screen that covers a window while a wake mission rings; Apple-only until Android has sleep alarms.
    static let wakeGuard = "wake.guard"
    /// The button that opens the tap challenge.
    static let wakeGuardTapOpen = "wake.guard.tapOpen"
    /// The tap challenge, which takes a tap anywhere.
    static let wakeGuardTap = "wake.guard.tap"
    /// The button that goes back from the tap challenge to scanning.
    static let wakeGuardTapBack = "wake.guard.tapBack"
    /// The debug menu and its alarm tool; Apple-only, because they try the platform features of Apple devices.
    static let debugOpen = "debug.open"
    /// The version label of the profile sheet, whose taps unlock the debug menu of the production build.
    static let profileVersion = "profile.version"
    static let debugMenu = "debug.menu"
    static let debugAlarmsRow = "debug.row.alarms"
    static let debugAlarmScreen = "debug.alarm"
    static let debugAlarmRefresh = "debug.alarm.refresh"
    static let debugAlarmPermission = "debug.alarm.permission"
    static let debugAlarmRequestPermission = "debug.alarm.permission.request"
    static let debugAlarmMission = "debug.alarm.mission"
    static let debugAlarmEditCodes = "debug.alarm.codes.edit"
    static let debugAlarmRepeat = "debug.alarm.repeat"
    static let debugAlarmTime = "debug.alarm.time"
    static let debugAlarmSchedule = "debug.alarm.schedule"
    static let debugAlarmIn10s = "debug.alarm.in10s"
    static let debugAlarmIn1m = "debug.alarm.in1m"
    static let debugAlarmIn5m = "debug.alarm.in5m"
    /// The cancel button of one alarm; the alarm's id follows.
    static let debugAlarmCancelPrefix = "debug.alarm.cancel."
    static let debugAlarmCancelAll = "debug.alarm.cancelAll"
    static let debugTriggerCode = "debug.trigger.code"
    static let debugTriggerRequestPermission = "debug.trigger.permission.request"
    static let debugTriggerIn10s = "debug.trigger.in10s"
    static let debugTriggerIn1m = "debug.trigger.in1m"
    static let debugTriggerIn5m = "debug.trigger.in5m"
    static let debugTriggerTime = "debug.trigger.time"
    static let debugTriggerSchedule = "debug.trigger.schedule"
    static let debugTriggerAddShortcut = "debug.trigger.shortcut.add"
    static let debugTriggerCancelPrefix = "debug.trigger.cancel."
    static let debugTriggerCancelAll = "debug.trigger.cancelAll"
}
