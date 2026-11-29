import SwiftUI

/// A toggle the person opened or closed, for its haptic: `count` tells two folds apart, `opened` says which way it
/// went.
public struct FoldHaptic: Equatable, Sendable {

    public private(set) var count = 0
    public private(set) var opened = false

    public init() {}

    /// Records a fold that `opened` the toggle or closed it.
    public mutating func record(opened: Bool) {
        count += 1
        self.opened = opened
    }
}

// MARK: - Fold feedback
extension View {

    /// Answers each fold `haptic` records: opening a toggle succeeds (`.success`), closing it is a rigid tap at 70 %
    /// of its full intensity.
    public func foldFeedback(_ haptic: FoldHaptic) -> some View {
        sensoryFeedback(trigger: haptic) { old, new in
            guard new.count != old.count else { return nil }
            return new.opened ? .success : .impact(flexibility: .rigid, intensity: 0.7)
        }
    }
}
