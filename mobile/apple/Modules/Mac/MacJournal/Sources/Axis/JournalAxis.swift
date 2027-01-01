import AppKit
import CoreKit
import MacKit
import SwiftUI

/// The time axis in SwiftUI. It draws no background of its own: the page lays it on glass.
struct JournalAxis: NSViewRepresentable {

    // MARK: - Dependencies
    let link: JournalAxisLink
    let rows: [JournalAxisRow]
    let selection: JournalSelection
    let today: String
    let onSelect: (JournalAxisCell, NSEvent.ModifierFlags) -> Void
    let onMove: (String) -> Void
    let onPageScroll: (NSEvent) -> Void
    let menu: (JournalAxisCell) -> NSMenu?
    let onVimMove: (MacVimDirection) -> Bool

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> JournalAxisNSView { JournalAxisNSView() }

    func updateNSView(_ view: JournalAxisNSView, context: Context) {
        link.view = view
        view.onSelect = onSelect
        view.onMove = onMove
        view.onPageScroll = onPageScroll
        view.menuForCell = menu
        view.onVimMove = onVimMove
        view.reducesMotion = context.environment.accessibilityReduceMotion
        view.update(rows: rows, selection: selection, today: today)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: JournalAxisNSView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: JournalAxisLayout.height)
    }
}

/// How the page brings the axis back to a period that is selected already, which changes no state to follow.
@MainActor
final class JournalAxisLink {

    weak var view: JournalAxisNSView?

    func center(on selection: JournalSelection) { view?.center(on: selection) }
}
