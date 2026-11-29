import DesignSystem
import SwiftUI

/// The solid layer the diary's axis lies on: the page's own plain colour, so the strip behind the pinned row and the
/// layer under the axis meet without a seam wherever they are, and only the divider under the axis sets it off.
struct JournalHeaderMaterial: View {

    var body: some View {
        JournalColors.page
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
