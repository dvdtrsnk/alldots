import MacKit
import SwiftUI

/// The bar the axis lies on, over the top of the page: the page scrolled under it shows through blurred, and a hairline
/// ends it. The axis is in the middle and no wider than a calm row of periods.
struct JournalHeader<Axis: View>: View {

    // MARK: - Dependencies
    @ViewBuilder let axis: Axis

    // MARK: - Body
    var body: some View {
        axis
            .frame(maxWidth: JournalAxisLayout.maxWidth)
            .frame(maxWidth: .infinity)
            .padding(.top, JournalHeaderLayout.top)
            .padding(.bottom, JournalHeaderLayout.bottom)
            .background { Color.clear.macGlass(.sidebar, in: .rect) }
            .overlay(alignment: .bottom) {
                Divider().accessibilityHidden(true)
            }
    }
}

enum JournalHeaderLayout {

    static let top: CGFloat = 4
    static let bottom: CGFloat = 8
    static var height: CGFloat { top + JournalAxisLayout.height + bottom }
}
