import AppKit
import SwiftUI
import UserNotifications

/// What the person answered when macOS asked whether Alldots may notify.
enum NotificationPermission: Equatable, Sendable {

    case undecided
    case denied
    case allowed

    // MARK: - Reading
    static func current() async -> NotificationPermission {
        switch await UNUserNotificationCenter.current().notificationSettings().authorizationStatus {
        case .notDetermined: .undecided
        case .denied: .denied
        default: .allowed
        }
    }

    // MARK: - System Settings
    /// Opens the page of this app in Notifications of System Settings, where an answer is changed.
    @MainActor
    static func openSystemSettings() {
        let page = "x-apple.systempreferences:com.apple.Notifications-Settings.extension"
        let app = Bundle.main.bundleIdentifier.map { "?id=\($0)" } ?? ""
        guard let url = URL(string: page + app) else { return }
        NSWorkspace.shared.open(url)
    }
}

// MARK: - Request
extension EnvironmentValues {

    /// Asks the person for the permission to notify, unless they answered already, and plans the reminders once it is
    /// given. The app puts it on the Settings window.
    @Entry public var requestNotificationPermission: @MainActor () async -> Void = {}
}
