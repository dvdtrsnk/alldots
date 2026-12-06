import CoreKit

// MARK: - Occurrence
extension ItemDetailsState {

    /// A done, skipped or missed occurrence of a repeating task is history: its series is changed from the open one,
    /// so its repeat is shown but cannot be changed here.
    var repeatIsLocked: Bool {
        (done || skipped || missed) && repeats != .never
    }
}
