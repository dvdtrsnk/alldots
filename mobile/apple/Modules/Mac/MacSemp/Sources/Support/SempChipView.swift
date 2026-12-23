import CoreKit
import MacKit
import SwiftUI

/// An object a message is about: its icon in the color of its kind, and its name.
struct SempChipView: View {

    // MARK: - Dependencies
    let kind: SempTargetKind
    let label: String?
    var exists = true
    var help: String?
    /// Called by the remove button; nil for a chip that cannot be removed.
    var remove: (() -> Void)?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: kind.symbol)
                .font(.system(size: 11, weight: .medium))
                .foregroundStyle(exists ? kind.color : .secondary)
            Text(verbatim: name)
                .font(MacTypography.body)
                .lineLimit(1)
                .foregroundStyle(exists ? .primary : .secondary)
            if let remove {
                Button(action: remove) {
                    Image(systemName: "xmark")
                        .font(.system(size: 9, weight: .bold))
                        .foregroundStyle(.secondary)
                        .frame(width: 16, height: 16)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .macHelp(Text(verbatim: removeLabel))
            }
        }
        .padding(.leading, 7)
        .padding(.trailing, remove == nil ? 8 : 4)
        .frame(height: 24)
        .sempHug(maxWidth: 260)
        .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: MacMetrics.Radius.small))
        .help(help.map { "\(name) · \($0)" } ?? name)
        .accessibilityElement(children: remove == nil ? .combine : .contain)
    }
}

// MARK: - Text
private extension SempChipView {

    var name: String { label ?? String(localized: "semp.chip.gone", bundle: .module) }

    var removeLabel: String {
        String(
            format: String(localized: "semp.chip.remove", bundle: .module), locale: .current, kind.name, label ?? ""
        )
    }
}

/// Lays its views out in lines, like the words of a text.
struct SempFlow: Layout {

    // MARK: - Properties
    let spacing: CGFloat
    var alignment = HorizontalAlignment.leading

    // MARK: - Layout
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let lines = lines(of: subviews, in: proposal.width ?? .infinity)
        return CGSize(
            width: lines.map(\.width).max() ?? 0,
            height: lines.map(\.height).reduce(0, +) + spacing * CGFloat(max(lines.count - 1, 0))
        )
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var top = bounds.minY
        for line in lines(of: subviews, in: bounds.width) {
            var left = alignment == .trailing ? bounds.maxX - line.width : bounds.minX
            for index in line.indices {
                let size = size(of: subviews[index], in: bounds.width)
                subviews[index].place(at: CGPoint(x: left, y: top), proposal: ProposedViewSize(size))
                left += size.width + spacing
            }
            top += line.height + spacing
        }
    }

    // MARK: - Lines
    private struct Line {

        var indices: [Int] = []
        var width: CGFloat = 0
        var height: CGFloat = 0
    }

    private func size(of view: LayoutSubview, in width: CGFloat) -> CGSize {
        let ideal = view.sizeThatFits(.unspecified)
        return CGSize(width: min(ideal.width, width), height: ideal.height)
    }

    private func lines(of subviews: Subviews, in width: CGFloat) -> [Line] {
        var lines: [Line] = []
        for index in subviews.indices {
            let size = size(of: subviews[index], in: width)
            if let last = lines.last, last.width + spacing + size.width <= width {
                lines[lines.count - 1].indices.append(index)
                lines[lines.count - 1].width += spacing + size.width
                lines[lines.count - 1].height = max(last.height, size.height)
            } else {
                lines.append(Line(indices: [index], width: size.width, height: size.height))
            }
        }
        return lines
    }
}

/// Makes its one view as wide as it wants to be, but at most `maxWidth`, where its text then truncates or wraps.
private struct SempHug: Layout {

    // MARK: - Properties
    let maxWidth: CGFloat

    // MARK: - Layout
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        guard let view = subviews.first else { return .zero }
        let width = min(view.sizeThatFits(.unspecified).width, maxWidth, proposal.width ?? .infinity)
        return view.sizeThatFits(ProposedViewSize(width: width, height: nil))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        subviews.first?.place(at: bounds.origin, proposal: ProposedViewSize(bounds.size))
    }
}

// MARK: - Hugging
extension View {

    /// See `SempHug`.
    func sempHug(maxWidth: CGFloat) -> some View {
        SempHug(maxWidth: maxWidth) { self }
    }
}
