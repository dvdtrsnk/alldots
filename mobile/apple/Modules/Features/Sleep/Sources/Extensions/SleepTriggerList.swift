import CoreKit

/// The shortcut triggers the shared sleep state holds, as the sleep sheet edits them: a change makes a new list, which
/// the sheet sends as one `SleepTriggersAction.replace`.
extension [SleepShortcutTrigger] {

    /// The triggers whose shortcut the person fills in.
    var custom: [SleepShortcutTrigger] {
        filter { $0.kind == .custom }
    }

    /// The trigger that turns the Sleep Focus on, if there is one.
    var sleepModeOn: SleepShortcutTrigger? {
        first { $0.kind == .sleepModeOn }
    }

    /// The list with `trigger` added, or replacing the one with its id.
    func saving(_ trigger: SleepShortcutTrigger) -> [SleepShortcutTrigger] {
        var list = self
        if let index = list.firstIndex(where: { $0.id == trigger.id }) {
            list[index] = trigger
        } else {
            list.append(trigger)
        }
        return list
    }

    func removing(id: String) -> [SleepShortcutTrigger] {
        filter { $0.id != id }
    }
}
