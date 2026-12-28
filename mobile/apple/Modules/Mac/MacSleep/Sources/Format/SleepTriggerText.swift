import CoreKit
import Foundation

/// The words of a shortcut trigger, from its anchor and its offset: the line its notification carries, and what the
/// moment is called.
enum SleepTriggerText {

    /// "In 15 minutes the alarm rings", always true for the trigger's offset.
    static func line(of trigger: SleepShortcutTrigger) -> String {
        let minutes = abs(trigger.offsetMinutes)
        switch (trigger.anchor, trigger.offsetMinutes.signum()) {
        case (.alarm, -1): return String(localized: "sleep.trigger.text.before.alarm \(minutes)", bundle: .module)
        case (.alarm, 1): return String(localized: "sleep.trigger.text.after.alarm \(minutes)", bundle: .module)
        case (.alarm, _): return String(localized: "sleep.trigger.text.at.alarm", bundle: .module)
        case (.bedtime, -1): return String(localized: "sleep.trigger.text.before.bedtime \(minutes)", bundle: .module)
        case (.bedtime, 1): return String(localized: "sleep.trigger.text.after.bedtime \(minutes)", bundle: .module)
        case (.bedtime, _): return String(localized: "sleep.trigger.text.at.bedtime", bundle: .module)
        }
    }

    /// "15 minutes before the alarm".
    static func shortcutName(of trigger: SleepShortcutTrigger) -> String {
        let minutes = abs(trigger.offsetMinutes)
        switch (trigger.anchor, trigger.offsetMinutes.signum()) {
        case (.alarm, -1): return String(localized: "sleep.trigger.name.before.alarm \(minutes)", bundle: .module)
        case (.alarm, 1): return String(localized: "sleep.trigger.name.after.alarm \(minutes)", bundle: .module)
        case (.alarm, _): return String(localized: "sleep.trigger.name.at.alarm", bundle: .module)
        case (.bedtime, -1): return String(localized: "sleep.trigger.name.before.bedtime \(minutes)", bundle: .module)
        case (.bedtime, 1): return String(localized: "sleep.trigger.name.after.bedtime \(minutes)", bundle: .module)
        case (.bedtime, _): return String(localized: "sleep.trigger.name.at.bedtime", bundle: .module)
        }
    }
}
