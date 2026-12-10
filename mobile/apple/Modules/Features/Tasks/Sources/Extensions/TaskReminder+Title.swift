import CoreKit

extension TaskReminder {

    /// The catalog key of the option's name in the Reminder row of a task.
    var titleKey: String {
        switch self {
        case .off: "details.reminder.off"
        case .notification: "details.reminder.notification"
        case .alarm: "details.reminder.alarm"
        }
    }
}
