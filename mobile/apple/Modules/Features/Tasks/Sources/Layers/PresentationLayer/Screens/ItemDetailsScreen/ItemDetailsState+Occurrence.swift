import CoreKit

// MARK: - Copy
extension RepeatLock {

    /// The copy key of the footer that says under the Repeat row why the repeat cannot be changed.
    var hintKey: String {
        switch self {
        case .done: "details.done.repeatHint"
        case .skipped: "details.skipped.repeatHint"
        case .missed: "details.missed.repeatHint"
        }
    }
}
