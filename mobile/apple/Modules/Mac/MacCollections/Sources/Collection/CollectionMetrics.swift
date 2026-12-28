import MacKit
import SwiftUI

/// The measures all layouts of a collection share.
enum CollectionMetrics {

    static let margin = MacMetrics.Spacing.large
    /// The room a bar that floats over the foot of the page leaves around itself.
    static let barMargin: CGFloat = 16
    static let selectionBarRoom = MacMetrics.Glass.bar + barMargin
}
