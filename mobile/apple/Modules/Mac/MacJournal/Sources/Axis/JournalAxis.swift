import AppKit
import CoreKit
import SwiftUI

/// The time axis in SwiftUI. It draws no background of its own: the page lays it on glass.
struct JournalAxis: NSViewRepresentable {

    // MARK: - Dependencies
    let rows: [JournalAxisRow]
    let selection: JournalSelection
    let today: String
    let onSelect: (JournalAxisCell, NSEvent.ModifierFlags) -> Void
    let onMove: (String) -> Void
    let onPageScroll: (NSEvent) -> Void
    let menu: (JournalAxisCell) -> NSMenu?

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> JournalAxisNSView { JournalAxisNSView() }

    func updateNSView(_ view: JournalAxisNSView, context: Context) {
        view.onSelect = onSelect
        view.onMove = onMove
        view.onPageScroll = onPageScroll
        view.menuForCell = menu
        view.update(rows: rows, selection: selection, today: today)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: JournalAxisNSView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 0, height: JournalAxisLayout.height)
    }
}
