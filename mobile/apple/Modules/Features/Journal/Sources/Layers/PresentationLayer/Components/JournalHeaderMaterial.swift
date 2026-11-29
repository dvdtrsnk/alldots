import SwiftUI

/// The glass the diary's axis lies on, as the calendar's day header: it only blurs what lies under it and adds no
/// colour of its own. The calendar's header shows its paper's haze because the haze is under it; the diary's page is
/// plain, so its glass is the page's colour, with the page scrolled under it showing through blurred. The system's
/// thinnest material greys the page, so the page's colour is laid over it again, enough to keep it the page's colour
/// while what is under it still shows.
struct JournalHeaderMaterial: View {

    var body: some View {
        Rectangle()
            .fill(.ultraThinMaterial)
            .overlay(JournalColors.page.opacity(0.6))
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
