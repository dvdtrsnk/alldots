import CoreKit
import Foundation
import UserNotifications

/// What the app asks of the system's notification center: the permission, its scheduled local notifications and the
/// number on the icon. Plain values cross it, so the main actor never holds the system's notification objects.
protocol LocalNotificationCenter: Sendable {

    /// Whether the person allowed notifications, without asking.
    func isAuthorized() async -> Bool

    /// Whether the person has not been asked for the permission yet.
    func isUndecided() async -> Bool

    /// Asks the person for alerts, sounds and the badge the first time; afterwards answers what they chose.
    func requestAuthorization() async -> Bool

    /// The local notifications waiting to be shown, as they were scheduled.
    func pending() async -> [LocalNotification]

    func removePending(_ identifiers: [String])

    /// The notifications of this app that are shown in the notification center.
    func delivered() async -> [LocalNotification]

    /// Removes the notifications of this app that are already shown in the notification center.
    func removeAllDelivered()

    /// Removes the shown notifications with these identifiers.
    func removeDelivered(_ identifiers: [String])

    func schedule(_ notification: LocalNotification) async

    func setBadge(_ count: Int) async
}

/// One local notification, shown at `date`.
struct LocalNotification: Hashable, Sendable {

    let identifier: String
    let title: String
    let body: String
    let userInfo: [String: String]
    let date: Date
}

/// The `LocalNotificationCenter` of the system. A refused request (no permission, an invalid date) changes nothing; the
/// next plan of the reminders schedules them again. A notification fires at its moment whatever the device's time zone
/// is then: its trigger names the moment in UTC.
struct SystemNotificationCenter: LocalNotificationCenter {

    // MARK: - Protocol conformance
    func isAuthorized() async -> Bool {
        let status = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
        return status == .authorized || status == .provisional
    }

    func isUndecided() async -> Bool {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .notDetermined
    }

    func requestAuthorization() async -> Bool {
        let center = UNUserNotificationCenter.current()
        let granted = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        return granted ?? false
    }

    func pending() async -> [LocalNotification] {
        await UNUserNotificationCenter.current().pendingNotificationRequests().map { request in
            LocalNotification(
                identifier: request.identifier,
                title: request.content.title,
                body: request.content.body,
                userInfo: NotificationPayload.strings(of: request.content.userInfo),
                date: (request.trigger as? UNCalendarNotificationTrigger)?.nextTriggerDate() ?? .distantPast
            )
        }
    }

    func removePending(_ identifiers: [String]) {
        UNUserNotificationCenter.current().removePendingNotificationRequests(withIdentifiers: identifiers)
    }

    func delivered() async -> [LocalNotification] {
        await UNUserNotificationCenter.current().deliveredNotifications().map { notification in
            LocalNotification(
                identifier: notification.request.identifier,
                title: notification.request.content.title,
                body: notification.request.content.body,
                userInfo: NotificationPayload.strings(of: notification.request.content.userInfo),
                date: notification.date
            )
        }
    }

    func removeAllDelivered() {
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
    }

    func removeDelivered(_ identifiers: [String]) {
        UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: identifiers)
    }

    func schedule(_ notification: LocalNotification) async {
        let content = UNMutableNotificationContent()
        content.title = notification.title
        content.body = notification.body
        content.sound = .default
        content.userInfo = notification.userInfo
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let units: Set<Calendar.Component> = [.year, .month, .day, .hour, .minute, .second]
        var components = calendar.dateComponents(units, from: notification.date)
        components.calendar = calendar
        components.timeZone = .gmt
        let trigger = UNCalendarNotificationTrigger(dateMatching: components, repeats: false)
        let request = UNNotificationRequest(identifier: notification.identifier, content: content, trigger: trigger)
        try? await UNUserNotificationCenter.current().add(request)
    }

    func setBadge(_ count: Int) async {
        try? await UNUserNotificationCenter.current().setBadgeCount(count)
    }
}
