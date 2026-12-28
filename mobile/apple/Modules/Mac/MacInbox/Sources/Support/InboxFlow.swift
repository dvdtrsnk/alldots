import SwiftUI

/// Puts its children beside each other and goes on on the next line when the width runs out.
struct InboxFlow: Layout {

    // MARK: - Properties
    var spacing: CGFloat = 6

    // MARK: - Layout
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let places = places(in: proposal.width ?? .greatestFiniteMagnitude, subviews)
        return CGSize(width: places.map(\.maxX).max() ?? 0, height: places.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, place) in zip(subviews, places(in: bounds.width, subviews)) {
            view.place(
                at: CGPoint(x: bounds.minX + place.minX, y: bounds.minY + place.minY),
                proposal: ProposedViewSize(place.size)
            )
        }
    }

    // MARK: - Private
    private func places(in width: CGFloat, _ subviews: Subviews) -> [CGRect] {
        var places: [CGRect] = []
        var origin = CGPoint.zero
        var lineHeight: CGFloat = 0
        for view in subviews {
            let natural = view.sizeThatFits(.unspecified)
            let fits = natural.width <= width
            let size = fits ? natural : view.sizeThatFits(ProposedViewSize(width: width, height: nil))
            if origin.x > 0, origin.x + size.width > width {
                origin = CGPoint(x: 0, y: origin.y + lineHeight + spacing)
                lineHeight = 0
            }
            places.append(CGRect(origin: origin, size: size))
            origin.x += size.width + spacing
            lineHeight = max(lineHeight, size.height)
        }
        return places
    }
}
