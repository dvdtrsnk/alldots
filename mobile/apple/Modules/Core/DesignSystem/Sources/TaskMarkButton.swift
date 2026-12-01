import SwiftUI

/// What a tap on a task's check mark means.
public enum TaskMarkTap: Equatable, Sendable {

    /// The first tap: finish the task, or open it again when it is closed.
    case toggle
    /// A second tap right after the first: the task will not be done.
    case skip
}

/// Tells a tap on a task's check mark from the quick second tap that skips the task.
public enum TaskMarkTapRule {

    /// How long after a tap the next one is the second of a quick pair, in seconds.
    public static let quickWindow: TimeInterval = 0.45

    /// The meaning of a tap at `now`, given when the previous tap on the same mark was.
    public static func tap(previous: Date?, now: Date) -> TaskMarkTap {
        guard let previous, now.timeIntervalSince(previous) < quickWindow else { return .toggle }
        return .skip
    }
}

/// The button of a task's check mark. A tap finishes the task (or opens a closed one again); a second tap right after
/// it says the task will not be done, which the caller draws as a cross where a done task has a check. The first tap
/// acts at once, so a single tap never waits for a double-tap timeout.
public struct TaskMarkButton<Mark: View>: View {

    // MARK: - Dependencies
    private let enabled: Bool
    private let onToggle: () -> Void
    private let onSkip: () -> Void
    private let mark: Mark

    // MARK: - State
    @State private var lastTap: Date?

    // MARK: - Init
    public init(
        enabled: Bool = true,
        onToggle: @escaping () -> Void,
        onSkip: @escaping () -> Void,
        @ViewBuilder mark: () -> Mark
    ) {
        self.enabled = enabled
        self.onToggle = onToggle
        self.onSkip = onSkip
        self.mark = mark()
    }

    // MARK: - Body
    // A tap gesture rather than a Button: a Button takes a quick double tap as one tap, so the second tap of the pair
    // that skips the task would be lost.
    public var body: some View {
        mark
            .contentShape(Rectangle())
            .onTapGesture { if enabled { tapped() } }
            .opacity(enabled ? 1 : 0.4)
            .accessibilityElement(children: .combine)
            .accessibilityAddTraits(.isButton)
            .accessibilityRemoveTraits(enabled ? [] : .isButton)
            .accessibilityAction { if enabled { onToggle() } }
    }
}

// MARK: - Actions
private extension TaskMarkButton {

    func tapped() {
        let now = Date()
        switch TaskMarkTapRule.tap(previous: lastTap, now: now) {
        case .toggle:
            lastTap = now
            onToggle()
        case .skip:
            lastTap = nil
            onSkip()
        }
    }
}
