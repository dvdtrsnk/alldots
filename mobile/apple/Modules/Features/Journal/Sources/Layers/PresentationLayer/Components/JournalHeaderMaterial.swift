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

// MARK: - Kept at the top
extension View {

    /// Keeps a view that ends at the top of the scroll view's content there whatever the scroll: it covers the top of
    /// the screen, above the content's inset. Worked out as each frame is drawn, so it never lags the scroll.
    func keptAtTop() -> some View {
        visualEffect { content, proxy in
            content.offset(y: max(0, -proxy.frame(in: .scrollView).maxY))
        }
    }

    /// Holds a view that rests at the top of the scroll view's content where it rests while the page is pulled down
    /// past its top: the page below moves away from under it and springs back, and the view stays put, as a bar does.
    /// The scroll view's coordinate space starts at the content's top inset, where the view rests. Worked out as each
    /// frame is drawn, so it never lags the pull.
    func heldOnPull() -> some View {
        visualEffect { content, proxy in
            content.offset(y: -max(0, proxy.frame(in: .scrollView).minY))
        }
    }
}
