import Foundation

/// How the editor of a block takes the focus from the editor it replaces. The old editor lets go of the focus a
/// moment after the new one appeared and took it, and that loss would end editing. So the new editor takes the focus
/// once the old one has let go, and a loss shortly after it appeared is a handoff: the focus is taken again, and
/// editing goes on. Any later loss is the person leaving the editor.
@MainActor
final class NoteFocusHandoff {

    // MARK: - Dependencies
    private let window: Duration
    private let takes: Duration
    private let settles: Duration

    // MARK: - State
    private let clock = ContinuousClock()
    private var appearedAt: ContinuousClock.Instant?
    private var wait: Task<Void, Never>?

    // MARK: - Init
    /// - Parameters:
    ///   - window: how long after the editor appeared a loss of focus is still the handoff
    ///   - takes: how long after it appeared the editor takes the focus
    ///   - settles: how long after a loss in the handoff the focus is taken again
    init(
        window: Duration = .milliseconds(400),
        takes: Duration = .milliseconds(50),
        settles: Duration = .milliseconds(60)
    ) {
        self.window = window
        self.takes = takes
        self.settles = settles
    }

    // MARK: - Methods
    /// The editor appeared: `focus` takes the focus once the editor before it has let go.
    func appeared(focus: @escaping @MainActor () -> Void) {
        appearedAt = clock.now
        take(after: takes, focus)
    }

    /// The editor lost the focus. Whether that was the handoff, in which case `focus` takes it again.
    func lost(focus: @escaping @MainActor () -> Void) -> Bool {
        guard let appearedAt, clock.now - appearedAt < window else { return false }
        take(after: settles, focus)
        return true
    }

    /// The editor went away: a wait for the focus is dropped, and a loss of focus after it is no handoff.
    func cancel() {
        wait?.cancel()
        wait = nil
        appearedAt = nil
    }

    // MARK: - Private
    /// Takes the focus once `delay` has passed, unless a wait for it is already running.
    private func take(after delay: Duration, _ focus: @escaping @MainActor () -> Void) {
        guard wait == nil else { return }
        wait = Task { [weak self] in
            try? await Task.sleep(for: delay)
            guard !Task.isCancelled else { return }
            self?.wait = nil
            focus()
        }
    }
}
