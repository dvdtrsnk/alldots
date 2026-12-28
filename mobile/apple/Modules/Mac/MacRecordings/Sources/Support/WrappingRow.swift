import SwiftUI

/// Views one after another, going on in the next line where the width ends.
struct WrappingRow: Layout {

    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = places(in: proposal.width ?? .infinity, subviews)
        let ends = zip(places, subviews).map { place, view in
            let size = view.sizeThatFits(.init(width: proposal.width, height: nil))
            return CGSize(width: place.x + size.width, height: place.y + size.height)
        }
        return CGSize(width: ends.map(\.width).max() ?? 0, height: ends.map(\.height).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (place, view) in zip(places(in: bounds.width, subviews), subviews) {
            view.place(
                at: CGPoint(x: bounds.minX + place.x, y: bounds.minY + place.y),
                proposal: .init(width: bounds.width, height: nil)
            )
        }
    }

    private func places(in width: CGFloat, _ subviews: Subviews) -> [CGPoint] {
        var next = CGPoint.zero
        var lineHeight: CGFloat = 0
        return subviews.map { view in
            let size = view.sizeThatFits(.init(width: width, height: nil))
            if next.x > 0, next.x + size.width > width {
                next = CGPoint(x: 0, y: next.y + lineHeight + spacing)
                lineHeight = 0
            }
            defer {
                next.x += size.width + spacing
                lineHeight = max(lineHeight, size.height)
            }
            return next
        }
    }
}
