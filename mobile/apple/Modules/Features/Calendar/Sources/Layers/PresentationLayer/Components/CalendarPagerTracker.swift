import SwiftUI
import Synchronization

/// What the paging behaviour needs to know of the scroll as it happens: whether a finger drags it, where it is and
/// whether the pager moves it itself; and what the pager needs to know of the behaviour: whether a lift it decided is
/// still on its way to the pager.
/// The scroll view asks for its target outside the main actor, so the values sit behind a lock.
final class CalendarPagerTracker: Sendable {

    // MARK: - Properties
    private let state = Mutex(State())

    var isDragging: Bool {
        get { state.withLock { $0.isDragging } }
        set { state.withLock { $0.isDragging = newValue } }
    }

    var offset: CGFloat {
        get { state.withLock { $0.offset } }
        set { state.withLock { $0.offset = newValue } }
    }

    /// Set while the pager plays a move frame by frame, whose places the paging leaves as they are.
    var isPlaying: Bool {
        get { state.withLock { $0.isPlaying } }
        set { state.withLock { $0.isPlaying = newValue } }
    }

    /// Set from the moment a lift is decided until the pager takes the decision: the scroll may come to rest before.
    var isLiftPending: Bool {
        get { state.withLock { $0.isLiftPending } }
        set { state.withLock { $0.isLiftPending = newValue } }
    }

    /// Where the scroll view's own contents are, read on the main actor; set by what finds the scroll view. The offset
    /// above, handed on by SwiftUI after the fact, may be a frame or more behind.
    var liveOffsetSource: (@MainActor () -> CGFloat?)? {
        get { state.withLock { $0.liveOffsetSource } }
        set { state.withLock { $0.liveOffsetSource = newValue } }
    }

    /// The scroll view's own offset, read where it can be: on the main thread. The paging asks for its target there
    /// as a finger lifts; elsewhere, or without a source, this is `nil`.
    func liveOffset() -> CGFloat? {
        guard Thread.isMainThread, let source = liveOffsetSource else { return nil }
        return MainActor.assumeIsolated { source() }
    }

    /// Ends the drag the first time a lift is decided and tells whether this call was that first time, in which case
    /// the lift is pending from then on.
    func takeDrag() -> Bool {
        state.withLock { current in
            defer { current.isDragging = false }
            if current.isDragging { current.isLiftPending = true }
            return current.isDragging
        }
    }
}

// MARK: - Private
private extension CalendarPagerTracker {

    struct State {
        var isDragging = false
        var offset: CGFloat = 0
        var isLiftPending = false
        var isPlaying = false
        var liveOffsetSource: (@MainActor () -> CGFloat?)?
    }
}
