import CoreKit
import Foundation
import SleepFeature

// MARK: - Planning
/// What a reconcile does with the reminders and the shortcut triggers: it compares what the shared layer plans with
/// the local notifications the device holds and changes only the difference.
extension AppNotifications {

    /// Schedules the reminders planned now that the device does not hold yet and removes the ones it holds that are
    /// no longer planned or have changed; keeps them all when the plan could not be read. A reminder in `ringing` rings
    /// as an alarm, so it is not scheduled as a notification too.
    func resyncReminders(except ringing: Set<String>) async -> Bool {
        let start = now()
        guard let reminders = await service.reminders(from: start) else { return false }
        let planned = reminders
            .filter { $0.fireAt > start && !ringing.contains($0.identifier) }
            .map(notification(for:))
        let held = await scheduledReminders()
        let stale = held.filter { !planned.contains($0) }.map(\.identifier)
        if !stale.isEmpty { center.removePending(stale) }
        for notification in planned where !held.contains(notification) {
            await center.schedule(notification)
        }
        return true
    }

    /// Posts a notification for each night of each shortcut trigger the person set up, so an Apple Shortcut with a
    /// Notification trigger can react to its code. The triggers, the nights and the nights' skips come from the
    /// server's data in `schedule`; the notifications it holds are kept when that could not be read.
    func resyncTriggers(of schedule: SleepSchedule) async {
        let planned = SleepTriggerPlan.fires(of: schedule.triggers, for: schedule.moments, after: now()).map { fire in
            LocalNotification(
                identifier: fire.identifier,
                title: SleepTriggerText.notificationTitle,
                body: SleepTriggerText.body(of: fire.trigger),
                userInfo: [:],
                date: fire.date
            )
        }
        let held = await scheduledTriggers()
        let stale = held.filter { !planned.contains($0) }.map(\.identifier)
        if !stale.isEmpty { center.removePending(stale) }
        for notification in planned where !held.contains(notification) {
            await center.schedule(notification)
        }
    }

    func scheduledTriggers() async -> [LocalNotification] {
        await center.pending().filter { $0.identifier.hasPrefix(SleepTriggerPlan.identifierPrefix) }
    }

    func updateBadge() async {
        guard let badge = await service.badge() else { return }
        await center.setBadge(badge)
    }

    func scheduledReminders() async -> [LocalNotification] {
        await center.pending().filter { $0.identifier.hasPrefix(Self.reminderPrefix) }
    }

    /// Its date is whole seconds, as the system's calendar trigger holds it, so a reminder the device already holds
    /// compares equal to the one planned and is not scheduled again.
    func notification(for reminder: DeviceReminder) -> LocalNotification {
        let sameDay = Calendar.current.isDate(reminder.startsAt, inSameDayAs: reminder.fireAt)
        let time = reminder.startsAt.formatted(date: sameDay ? .omitted : .abbreviated, time: .shortened)
        let (title, key): (String, String.LocalizationValue) = switch reminder.kind {
        case .event: (reminder.title, "reminder.event.body")
        case .task: (reminder.title, "reminder.task.body")
        case .bedtime: (String(localized: "reminder.bedtime.title"), "reminder.bedtime.body")
        }
        return LocalNotification(
            identifier: Self.reminderPrefix + reminder.identifier,
            title: title,
            body: String(format: String(localized: key), locale: .current, time),
            userInfo: service.userInfo(of: reminder),
            date: Date(timeIntervalSince1970: reminder.fireAt.timeIntervalSince1970.rounded(.down))
        )
    }
}
