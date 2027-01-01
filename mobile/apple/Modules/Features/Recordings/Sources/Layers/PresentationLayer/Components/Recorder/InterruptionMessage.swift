import CoreKit
import SwiftUI

/// Whether a screen still has to say that its recorder's recording was interrupted. The recorder says so until the
/// person's next action, and closing the message is none: it must not reach an upload that is under way.
struct InterruptionMessage {

    // MARK: - Properties
    private var isClosed = false

    // MARK: - Methods
    func isDue(_ state: RecorderState) -> Bool {
        state.interrupted && !isClosed
    }

    mutating func close() {
        isClosed = true
    }

    /// The next recording that is interrupted is said again.
    mutating func follow(_ state: RecorderState) {
        if !state.interrupted { isClosed = false }
    }
}

// MARK: - On the screen
extension Binding where Value == InterruptionMessage {

    /// Whether the message of `recorder` is on the screen, unless something `holdsItBack`. Putting it away closes it.
    @MainActor
    func isShown(for recorder: RecorderViewModel, holdsItBack: Bool) -> Binding<Bool> {
        Binding<Bool>(
            get: { wrappedValue.isDue(recorder.state) && !holdsItBack },
            set: { shown in if !shown { wrappedValue.close() } }
        )
    }
}
