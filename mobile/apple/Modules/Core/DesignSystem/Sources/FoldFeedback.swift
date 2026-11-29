import SwiftUI

// MARK: - Fold feedback
extension View {

    /// Answers each fold the person makes, opening a toggle or closing it, with a rigid tap at 70 % of its full
    /// intensity. `folds` counts them.
    public func foldFeedback(_ folds: Int) -> some View {
        sensoryFeedback(.impact(flexibility: .rigid, intensity: 0.7), trigger: folds)
    }
}
