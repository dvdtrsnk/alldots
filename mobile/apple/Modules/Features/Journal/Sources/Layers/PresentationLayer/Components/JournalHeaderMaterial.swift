import DesignSystem
import SwiftUI

/// The glass the diary's axis lies on, as the calendar's day header: see-through, so the page scrolled under it shows
/// through blurred into its colours, without its shapes.
struct JournalHeaderMaterial: View {

    var body: some View {
        Rectangle()
            .fill(.ultraThinMaterial)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// The line that ends the axis's material, as the calendar's day header ends: half a point of the system separator.
struct JournalDivider: View {

    var body: some View {
        Rectangle()
            .fill(.separator)
            .frame(height: 0.5)
            .accessibilityHidden(true)
    }
}
