import DesignSystem
import SwiftUI

/// The glass the diary's axis lies on, the calendar's day header's: the haze the calendar's paper starts with, its
/// colours made more vivid as the calendar's blurred backdrop makes them and veiled a little. Its colours change only
/// across, never down, so the strip behind the selected row and the layer under the axis meet without a seam.
struct JournalHeaderMaterial: View {

    var body: some View {
        LinearGradient(colors: PaperPattern.topColors, startPoint: .leading, endPoint: .trailing)
            .saturation(1.8)
            .overlay(.background.opacity(0.12))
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
