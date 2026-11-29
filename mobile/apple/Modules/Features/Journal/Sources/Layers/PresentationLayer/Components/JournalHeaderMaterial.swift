import DesignSystem
import SwiftUI

/// The glass the diary's axis lies on, as the calendar's day header: the haze the calendar's paper starts with, made
/// as vivid as the calendar's blurred backdrop makes it and veiled a little, over a blur of the page scrolled under it,
/// which shows through without its shapes. The haze lets a little of that blur through, as the calendar's lets the
/// colours of its items through.
struct JournalHeaderMaterial: View {

    var body: some View {
        ZStack {
            Rectangle().fill(.ultraThinMaterial)
            LinearGradient(colors: PaperPattern.topColors, startPoint: .leading, endPoint: .trailing)
                .saturation(1.8)
                .opacity(0.9)
        }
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
