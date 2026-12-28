import SwiftUI

/// Puts its children beside each other and goes on on the next line when the width runs out.
struct FlowRow: Layout {

    var spacing: CGFloat = 4

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = lines(within: proposal.width ?? .greatestFiniteMagnitude, subviews)
        return CGSize(
            width: lines.map(\.width).max() ?? 0,
            height: lines.map(\.height).reduce(0, +) + spacing * CGFloat(max(lines.count - 1, 0))
        )
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var top = bounds.minY
        for line in lines(within: bounds.width, subviews) {
            var leading = bounds.minX
            for index in line.indices {
                let size = size(of: subviews[index], within: bounds.width)
                subviews[index].place(
                    at: CGPoint(x: leading, y: top + (line.height - size.height) / 2),
                    proposal: ProposedViewSize(size)
                )
                leading += size.width + spacing
            }
            top += line.height + spacing
        }
    }

    private struct Line {

        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func size(of view: LayoutSubview, within width: CGFloat) -> CGSize {
        let natural = view.sizeThatFits(.unspecified)
        return natural.width <= width ? natural : view.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }

    private func lines(within width: CGFloat, _ subviews: Subviews) -> [Line] {
        var lines = [Line()]
        for index in subviews.indices {
            let size = size(of: subviews[index], within: width)
            let last = lines[lines.count - 1]
            if !last.indices.isEmpty, last.width + spacing + size.width > width { lines.append(Line()) }
            let isFirst = lines[lines.count - 1].indices.isEmpty
            lines[lines.count - 1].indices.append(index)
            lines[lines.count - 1].width += size.width + (isFirst ? 0 : spacing)
            lines[lines.count - 1].height = max(lines[lines.count - 1].height, size.height)
        }
        return lines
    }
}
