import Foundation

/// What the app does to keep this device's system alarms in step with the reminders of tasks that ring as an alarm,
/// decided in the shared layer from the same plan as the reminders' notifications. A run that did not finish, because
/// the task awaiting it was cancelled, answers nil.
@MainActor
public protocol TaskAlarmService: AnyObject {

    /// Reads the task reminders and brings the device's alarms in step with them. Reminders that cannot be read keep
    /// the alarms.
    @discardableResult
    func syncTaskAlarms() async -> TaskAlarmOutcome?

    /// Nobody is signed in: removes the task alarms of the person who was, apart from one that rings now.
    @discardableResult
    func removeTaskAlarms() async -> TaskAlarmOutcome?
}
