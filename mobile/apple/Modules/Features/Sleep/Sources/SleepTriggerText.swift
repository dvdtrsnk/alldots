import CoreKit
import Foundation

/// The words of a shortcut trigger: the line the notification and the list show and the name the person gives the
/// shortcut, both worded from the anchor and the offset.
public enum SleepTriggerText {

    /// "In 15 minutes the alarm rings", always true for the trigger's offset.
    public static func line(of trigger: SleepShortcutTrigger) -> String {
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

    /// The body of the notification: the line and the code the shortcut filters on.
    public static func body(of trigger: SleepShortcutTrigger) -> String {
        "\(line(of: trigger)) (\(trigger.code))"
    }

    public static var notificationTitle: String {
        String(localized: "sleep.trigger.notification.title", bundle: .module)
    }

    /// "15 minutes before the alarm", the name that fits the shortcut.
    public static func shortcutName(of trigger: SleepShortcutTrigger) -> String {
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
