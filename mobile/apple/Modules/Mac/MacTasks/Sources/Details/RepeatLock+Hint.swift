import CoreKit

// MARK: - Words
extension RepeatLock {

    /// The copy key of the sentence under the Repeat row that says why the repeat cannot be changed.
    var hintKey: String {
        switch self {
        case .done: "details.done.repeatHint"
        case .skipped: "details.skipped.repeatHint"
        case .missed: "details.missed.repeatHint"
        }
    }
}
