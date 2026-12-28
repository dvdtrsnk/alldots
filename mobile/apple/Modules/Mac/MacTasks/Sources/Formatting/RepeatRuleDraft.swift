import CoreKit

/// What the custom repeat editor shows its choices in and by; the shared layer decides what they do to the rule.
enum RepeatRuleDraft {

    /// The ISO weekdays in the order the week is shown: it starts on Monday everywhere in the app.
    static let isoWeekdays = Array(1...7)

    static func frequencyTitle(_ frequency: RepeatRule.Frequency) -> String {
        switch frequency {
        case .daily: String(localized: "repeat.editor.frequency.daily", bundle: .module)
        case .weekly: String(localized: "repeat.editor.frequency.weekly", bundle: .module)
        case .monthly: String(localized: "repeat.editor.frequency.monthly", bundle: .module)
        case .yearly: String(localized: "repeat.editor.frequency.yearly", bundle: .module)
        case .dates: String(localized: "repeat.editor.frequency.dates", bundle: .module)
        }
    }
}
