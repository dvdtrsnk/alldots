import AppKit
import CoreKit
import SwiftUI

/// The diary's pages in SwiftUI. The pages keep the environment of the place the pager is in.
struct JournalPager<Page: View>: NSViewRepresentable {

    // MARK: - Dependencies
    let state: JournalState
    let paper: JournalPaper
    /// How much of the top of the pages the axis covers.
    let topInset: CGFloat
    let link: JournalPagerLink
    let onTurn: (Int) -> Void
    /// The page of a slot from its content, nil while its period is not read; `isInView` for the one in view.
    @ViewBuilder let page: (_ content: JournalPeriodContent?, _ slot: Int, _ isInView: Bool) -> Page

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> JournalPagerView { JournalPagerView() }

    func updateNSView(_ view: JournalPagerView, context: Context) {
        let environment = context.environment
        link.view = view
        view.paper = paper
        view.topInset = topInset
        view.strip.reducesMotion = environment.accessibilityReduceMotion
        view.onTurn = onTurn
        view.page = { content, slot, isInView in
            AnyView(page(content, slot, isInView).environment(\.self, environment))
        }
        view.update(state)
    }
}

/// How the axis hands a scroll along the page to the page under it.
@MainActor
final class JournalPagerLink {

    weak var view: JournalPagerView?

    func scroll(_ event: NSEvent) { view?.scrollPage(event) }
}
