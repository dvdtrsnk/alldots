@preconcurrency internal import SharedSDK

/// How a series ends: never, on a day, or after a number of times.
public enum RepeatEnding: Hashable, Sendable, CaseIterable {

    case never, onDate, afterCount
}

/// The custom repeat editor by the rules of the shared layer: the rule it starts from, what a choice in it changes,
/// and the rule it saves. A `day` is the one of the task (`yyyy-MM-dd`), or today for a task without one.
extension RepeatRule {

    // MARK: - Editing
    /// The task's own `rule` when it was composed; otherwise one that starts like the preset `repeats`, from `day`.
    public static func initial(_ repeats: TaskRepeat, rule: RepeatRule?, day: String) -> RepeatRule {
        RepeatRule(SharedSDK.RepeatRuleEditor.shared.initial(repeat: repeats.shared, rule: rule?.shared, day: day))
    }

    /// Switched to `frequency`; a pattern the rule has no day for yet starts on `day`.
    public func switched(to frequency: Frequency, day: String) -> RepeatRule {
        RepeatRule(SharedSDK.RepeatRuleEditor.shared.switched(draft: shared, frequency: frequency.shared, day: day))
    }

    /// Repeating by the task's day or, with `afterCompletion`, after the task is completed. Specific days have no
    /// completion to wait for, so choosing that for them switches to a daily repeat.
    public func withBasis(afterCompletion: Bool, day: String) -> RepeatRule {
        RepeatRule(
            SharedSDK.RepeatRuleEditor.shared.withBasis(draft: shared, afterCompletion: afterCompletion, day: day)
        )
    }

    /// As it is saved: without what its frequency and pattern do not use, with the end `ending` picks and, for specific
    /// days, the picked `dates`.
    public func normalized(ending: RepeatEnding, dates: [String], day: String) -> RepeatRule {
        RepeatRule(SharedSDK.RepeatRuleEditor.shared.normalized(
            draft: shared,
            ending: ending.shared,
            dates: dates,
            day: day
        ))
    }

    /// How the series ends.
    public var ending: RepeatEnding { RepeatEnding(SharedSDK.RepeatRuleEditor.shared.ending(rule: shared)) }

    /// Whether the rule, normalized, falls on any day at all.
    public var isValid: Bool { SharedSDK.RepeatRuleEditor.shared.isValid(rule: shared) }

    /// The first days of the rule on or after `day`; none for a rule that is not valid.
    public func preview(from day: String) -> [String] {
        SharedSDK.RepeatRuleEditor.shared.preview(rule: shared, day: day)
    }

    // MARK: - Choices
    /// The periods the rule can count in.
    public var frequencies: [Frequency] {
        SharedSDK.RepeatRuleChoices.shared.frequencies(draft: shared).map(Frequency.init)
    }

    /// Whether the series can leave out the weekends.
    public var allowsSkippingWeekends: Bool {
        SharedSDK.RepeatRuleChoices.shared.allowsSkippingWeekends(draft: shared)
    }

    /// The longest interval offered for the rule's frequency.
    public var maxInterval: Int {
        Int(SharedSDK.RepeatRuleChoices.shared.maxInterval(frequency: frequency.shared))
    }

    /// The days `month` (1 to 12) can have: 29 for February.
    public static func daysInMonth(_ month: Int) -> Int {
        Int(SharedSDK.RepeatRuleChoices.shared.daysInMonth(month: Int32(month)))
    }
}

// MARK: - Mapping of the ending
extension RepeatEnding {

    init(_ ending: SharedSDK.RepeatEnding) {
        switch ending {
        case .never: self = .never
        case .onDate: self = .onDate
        case .afterCount: self = .afterCount
        }
    }

    var shared: SharedSDK.RepeatEnding {
        switch self {
        case .never: .never
        case .onDate: .onDate
        case .afterCount: .afterCount
        }
    }
}
