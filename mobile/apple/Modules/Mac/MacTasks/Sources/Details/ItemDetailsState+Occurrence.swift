import CoreKit

/// Why the repeat of an occurrence cannot be changed from its details.
enum RepeatLock: Equatable, CaseIterable {

    case done
    case skipped
    case missed

    /// The copy key of the sentence that says so under the Repeat row.
    var hintKey: String {
        switch self {
        case .done: "details.done.repeatHint"
        case .skipped: "details.skipped.repeatHint"
        case .missed: "details.missed.repeatHint"
        }
    }
}

// MARK: - Occurrence
extension ItemDetailsState {

    /// A done, skipped or missed occurrence of a repeating task is history: its series is changed from the open one,
    /// so its repeat is shown but cannot be changed here.
    var repeatLock: RepeatLock? {
        guard repeats != .never else { return nil }
        if missed { return .missed }
        if done { return .done }
        return skipped ? .skipped : nil
    }
}
