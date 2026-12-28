import SwiftUI

/// Lays its views out like words: in lines as wide as there is room for. A view that asks for more than the rest of a
/// line begins the next one.
struct MailFlow: Layout {

    // MARK: - Dependencies
    var spacing: CGFloat = 6
    var lineSpacing: CGFloat = 6
    /// Whether the last view takes what is left of its line, as the field behind the recipients does.
    var stretchesLast = false

    // MARK: - Layout
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = lines(width: proposal.width ?? .infinity, subviews: subviews)
        let widest = lines.map { $0.last.map { $0.leading + $0.size.width } ?? 0 }.max() ?? 0
        let isBounded = stretchesLast && proposal.width?.isFinite == true
        return CGSize(width: isBounded ? proposal.width ?? widest : widest, height: height(of: lines))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var top = bounds.minY
        for line in lines(width: bounds.width, subviews: subviews) {
            let height = line.map(\.size.height).max() ?? 0
            for part in line {
                subviews[part.index].place(
                    at: CGPoint(x: bounds.minX + part.leading, y: top + (height - part.size.height) / 2),
                    proposal: ProposedViewSize(part.size)
                )
            }
            top += height + lineSpacing
        }
    }

    // MARK: - Private
    private struct Part {

        let index: Int
        let leading: CGFloat
        var size: CGSize
    }

    private func lines(width: CGFloat, subviews: Subviews) -> [[Part]] {
        var lines: [[Part]] = [[]]
        var end: CGFloat = 0
        for index in subviews.indices {
            var size = subviews[index].sizeThatFits(.unspecified)
            size.width = min(size.width, width)
            if let last = lines.last, !last.isEmpty, end + spacing + size.width > width {
                lines.append([])
                end = 0
            }
            let leading = lines.last?.isEmpty == false ? end + spacing : 0
            if stretchesLast && index == subviews.indices.last && width.isFinite { size.width = width - leading }
            lines[lines.count - 1].append(Part(index: index, leading: leading, size: size))
            end = leading + size.width
        }
        return lines
    }

    private func height(of lines: [[Part]]) -> CGFloat {
        let heights = lines.map { $0.map(\.size.height).max() ?? 0 }
        return heights.reduce(0, +) + lineSpacing * CGFloat(max(lines.count - 1, 0))
    }
}
