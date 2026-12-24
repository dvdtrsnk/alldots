import DesignSystem
import SwiftUI

/// A page to read and write on: a vertical scroll with the content in a centred column of at most
/// `MacMetrics.readingWidth`, over the app's paper. Tables, boards, calendars and mail use the full width and no
/// scaffold.
public struct MacReadingPage<Content: View>: View {

    // MARK: - Dependencies
    private let width: CGFloat
    private let content: Content
    @State private var paper = PaperScroll()
    @Environment(\.macPagePlacement)
    private var placement

    // MARK: - Init
    public init(width: CGFloat = MacMetrics.readingWidth, @ViewBuilder content: () -> Content) {
        self.width = width
        self.content = content()
    }

    // MARK: - Body
    public var body: some View {
        ScrollView {
            content
                .frame(maxWidth: width, alignment: .leading)
                .padding(.horizontal, MacMetrics.readingMargin)
                .padding(.top, MacMetrics.Spacing.large)
                .padding(.bottom, 80)
                .frame(maxWidth: .infinity)
        }
        .paperScroll(paper)
        .macEdgeOnceScrolled()
        .background {
            // Inside another page the paper would start with an edge in the middle of it.
            if placement != .embedded { MacPaper(scroll: paper) }
        }
    }
}

/// The app's paper behind a page, kept faint: the Mac's pages are wide, and the haze of the phone would be loud. It
/// reaches under every bar.
public struct MacPaper: View {

    // MARK: - Dependencies
    @State private var ownScroll = PaperScroll()
    private let scroll: PaperScroll?

    // MARK: - Init
    /// `scroll` moves the paper with the page's scroll (`.paperScroll(_:)`).
    public init(scroll: PaperScroll? = nil) {
        self.scroll = scroll
    }

    // MARK: - Body
    public var body: some View {
        // As one picture: faded one by one, the page's colour would show through its haze and end in an edge.
        PaperBackground(scroll: scroll ?? ownScroll).compositingGroup().opacity(0.55).ignoresSafeArea()
    }
}
