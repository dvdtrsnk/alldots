import CoreKit
import SwiftUI

/// Lays the pager's slots over one another at its top, each as wide as the pager and as tall as its page, and is as
/// tall as the slot `live`: the pages beside the view never make the page taller.
struct JournalPagerLayout: Layout {

    let live: Int

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 0
        let height = subviews.indices.contains(live)
            ? subviews[live].sizeThatFits(ProposedViewSize(width: width, height: nil)).height
            : 0
        return CGSize(width: width, height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for subview in subviews {
            subview.place(
                at: bounds.origin,
                anchor: .topLeading,
                proposal: ProposedViewSize(width: bounds.width, height: nil)
            )
        }
    }
}

/// A turn of the page to a period already selected, from the page `leaving` showed: `steps` is `1` for a later period
/// and `-1` for an earlier one. `id` tells two turns to the same period apart.
struct JournalPageTurnRequest: Equatable {

    let id: Int
    let steps: Int
    let target: JournalSelection
    let leaving: JournalState
}

// MARK: - Picking on the axis
extension JournalPageTurnRequest {

    /// The turn a period picked on the axis asks for: to its side of `selection`, from the page `leaving` showed, with
    /// an id after `previous`'s. `nil` for a period of another kind (the page changes in place) or the selected one.
    init?(
        picking cell: JournalAxisCell,
        from selection: JournalSelection,
        after previous: Self?,
        leaving: JournalState
    ) {
        self.init(
            to: JournalSelection(kind: cell.kind, start: cell.start),
            from: selection,
            after: previous,
            leaving: leaving
        )
    }

    /// The turn to `target` from `selection`, to its side: `nil` for a period of another kind or the selected one.
    init?(to target: JournalSelection, from selection: JournalSelection, after previous: Self?, leaving: JournalState) {
        guard target.kind == selection.kind, target.start != selection.start else { return nil }
        self.init(
            id: (previous?.id ?? 0) + 1,
            steps: target.start > selection.start ? 1 : -1,
            target: target,
            leaving: leaving
        )
    }
}

/// A turn of the page that waits for the period it goes to: the side it turns to, the state the page leaving showed,
/// and where the finger left that page and how fast it moved it.
struct JournalPendingTurn {

    let id = UUID()
    let steps: Int
    let target: JournalSelection
    let leaving: JournalState
    let from: CGFloat
    let speed: CGFloat
}

/// Moves a page sideways by `shift`, as one transform of everything it draws.
struct JournalSlide: GeometryEffect {

    var shift: CGFloat

    var animatableData: CGFloat {
        get { shift }
        set { shift = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        ProjectionTransform(CGAffineTransform(translationX: shift, y: 0))
    }
}

/// The finger's last positions with their times, for the speed it lifts at.
struct JournalTurnSamples {

    private var points: [(position: CGFloat, time: TimeInterval)] = []

    mutating func add(_ position: CGFloat) {
        let now = Date.timeIntervalSinceReferenceDate
        points.append((position, now))
        points.removeAll { now - $0.time > 0.1 }
    }

    /// Points a second over the last tenth of a second.
    var speed: CGFloat {
        guard let first = points.first, let last = points.last, last.time > first.time else { return 0 }
        return (last.position - first.position) / CGFloat(last.time - first.time)
    }
}

// MARK: - Page placement
extension View {

    /// A page of the pager at the top of the pager's bounds, as tall as its content needs and not as the room the
    /// bounds leave: a page with a flexible view (an empty note) would grow to fill them.
    func atTopOfPager() -> some View {
        fixedSize(horizontal: false, vertical: true).frame(maxHeight: .infinity, alignment: .top)
    }
}
