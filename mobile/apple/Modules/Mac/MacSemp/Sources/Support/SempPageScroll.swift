import MacKit
import SwiftUI

/// The scroll of a page of Semp to read: a centred column, narrower margins in a panel at the side.
struct SempPageScroll<Content: View>: View {

    // MARK: - Dependencies
    /// The row the keyboard is on, which stays in sight.
    var cursor: String?
    @ViewBuilder let content: Content
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Body
    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                content
                    .frame(maxWidth: 680, alignment: .leading)
                    .padding(.horizontal, placement == .tab ? MacMetrics.readingMargin : 18)
                    .padding(.top, placement == .tab ? 20 : 12)
                    .padding(.bottom, 48)
                    .frame(maxWidth: .infinity)
                    // A click beside a field ends the writing in it.
                    .background {
                        Color.clear.contentShape(.rect).onTapGesture { NSApp.keyWindow?.makeFirstResponder(nil) }
                    }
            }
            .macEdgeOnceScrolled()
            .onChange(of: cursor) { _, id in
                if let id { withAnimation(MacMetrics.animation) { proxy.scrollTo(id) } }
            }
        }
    }
}
