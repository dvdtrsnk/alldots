import CoreKit
import SwiftUI

/// Runs the shortcut that turns the Sleep Focus off, which the Shortcuts URL scheme opens by name and which ends by
/// opening the app. It runs when the alarm stopped and the person asked for it: from the wake guard, which stops the
/// alarm in the app, or from the alarm's Stop button, whose request waits until a scene is active.
@MainActor
enum SleepModeOffRunner {

    /// The alarm stopped in the app: runs the shortcut now when the person turned it on.
    static func alarmStopped(
        store: SleepModeOff = .standard,
        open: @MainActor (URL) -> Void = systemOpen
    ) {
        guard store.request() else { return }
        run(store: store, open: open)
    }

    /// Runs the shortcut when a recent stop waits for it.
    static func run(
        store: SleepModeOff = .standard,
        open: @MainActor (URL) -> Void = systemOpen
    ) {
        guard store.takeRequest(), let url = SleepModeOff.url else { return }
        open(url)
    }

    static func systemOpen(_ url: URL) {
        #if os(iOS)
        UIApplication.shared.open(url)
        #else
        NSWorkspace.shared.open(url)
        #endif
    }
}
