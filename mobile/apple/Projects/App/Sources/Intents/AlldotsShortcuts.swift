import AppIntents

/// The App Shortcuts of the app, which the Shortcuts app lists and the Action button runs without the person composing
/// anything (Settings › Action Button › Shortcut › Alldots).
struct AlldotsShortcuts: AppShortcutsProvider {

    // MARK: - Shared
    static var appShortcuts: [AppShortcut] {
        AppShortcut(
            intent: AddToInboxIntent(),
            phrases: [
                "Add to \(.applicationName) Inbox",
                "Add to Inbox in \(.applicationName)",
                "Capture in \(.applicationName)"
            ],
            shortTitle: "intent.addToInbox.title",
            systemImageName: "tray.and.arrow.down"
        )
        AppShortcut(
            intent: PauseBeforeAppIntent(),
            phrases: [
                "Pause before opening an app with \(.applicationName)",
                "Pause in \(.applicationName)"
            ],
            shortTitle: "intent.pauseBeforeApp.shortTitle",
            systemImageName: "hand.raised"
        )
        AppShortcut(
            intent: PauseCurrentAppIntent(),
            phrases: [
                "Pause the current app with \(.applicationName)",
                "Pause the open app in \(.applicationName)"
            ],
            shortTitle: "intent.pauseCurrentApp.shortTitle",
            systemImageName: "hand.raised.fill"
        )
        AppShortcut(
            intent: RefreshAlldotsIntent(),
            phrases: [
                "Refresh \(.applicationName)",
                "Update \(.applicationName)"
            ],
            shortTitle: "intent.refresh.title",
            systemImageName: "arrow.clockwise"
        )
    }
}
