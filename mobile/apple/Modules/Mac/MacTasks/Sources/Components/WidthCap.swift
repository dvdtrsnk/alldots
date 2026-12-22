import SwiftUI

/// Gives its one child the width it wants up to `limit`, where a flexible frame would always take the limit.
private struct WidthCap: Layout {

    let limit: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let child = subviews.first else { return .zero }
        let natural = child.sizeThatFits(.unspecified)
        let width = min(natural.width, limit, proposal.width ?? limit)
        return child.sizeThatFits(ProposedViewSize(width: width, height: proposal.height))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

// MARK: - Width
extension View {

    /// As wide as the view wants to be, at most `limit`, where a text is cut.
    func widthCapped(_ limit: CGFloat) -> some View {
        WidthCap(limit: limit) { self }
    }
}
