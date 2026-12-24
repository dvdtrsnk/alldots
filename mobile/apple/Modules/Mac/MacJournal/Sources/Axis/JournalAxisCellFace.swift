import AppKit
import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// One period on a row of the axis: its text, behind the selected one a flat capsule in the deep accent, and a faint
/// one under the pointer. The day, month and year of today's date are in gold and weekends greyed; the selected and
/// today's period are a little bolder.
///
/// A row keeps a few of these and gives them new periods as it scrolls, so their number does not depend on how many
/// periods the row holds.
@MainActor
final class JournalAxisCellFace {

    // MARK: - Properties
    let layer = CALayer()
    let text = CATextLayer()
    let pill = CALayer()
    private let hover = CALayer()
    private(set) var cell: JournalAxisCell?
    private var textSize = CGSize.zero

    // MARK: - Init
    init() {
        pill.opacity = 0
        pill.transform = CATransform3DMakeScale(Self.shrunk, Self.shrunk, 1)
        hover.opacity = 0
        text.alignmentMode = .center
        text.truncationMode = .none
        [hover, pill, text].forEach(layer.addSublayer)
    }

    // MARK: - Content
    /// Shows `cell`. When it is the period this face already showed, its capsule grows or shrinks to the new
    /// selection with `animated`; otherwise it is simply there.
    func configure(_ cell: JournalAxisCell, animated: Bool) {
        guard self.cell != cell else { return }
        let isSame = self.cell?.start == cell.start && self.cell?.kind == cell.kind
        let wasSelected = self.cell?.current ?? false
        self.cell = cell
        // The layer draws its new text after this update and would fade to it on its own.
        text.actions = animated ? nil : ["contents": NSNull()]
        refreshStyle()
        setSelected(cell.current, animated: animated && isSame && wasSelected != cell.current)
    }

    /// Takes the colors of the current appearance and the scale of the window. The caller makes the appearance current.
    func refreshStyle() {
        guard let cell else { return }
        let isEmphasized = cell.current || cell.today
        let font = NSFont.systemFont(ofSize: cell.kind.fontSize, weight: isEmphasized ? .semibold : .regular)
        let string = NSAttributedString(
            string: cell.title,
            attributes: [.font: font, .foregroundColor: Self.color(of: cell).resolved]
        )
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        text.contentsScale = layer.contentsScale
        text.string = string
        textSize = string.size()
        // The capsule is in gold when the selected period holds today, in the accent otherwise.
        pill.backgroundColor = NSColor(cell.today ? Theme.Colors.today : Theme.Colors.selection).cgColor
        hover.backgroundColor = NSColor.labelColor.withAlphaComponent(MacMetrics.Fill.hover).cgColor
        layOut()
        CATransaction.commit()
    }

    private static func color(of cell: JournalAxisCell) -> NSColor {
        if cell.current { return cell.today ? onGold : .white }
        if cell.today { return NSColor(Theme.Colors.today) }
        return cell.isWeekend ? .secondaryLabelColor : .labelColor
    }

    // MARK: - Layout
    private func layOut() {
        let bounds = layer.bounds
        let size = CGSize(width: ceil(textSize.width) + 2, height: ceil(textSize.height))
        text.frame = CGRect(
            x: pixel((bounds.width - size.width) / 2),
            y: pixel((bounds.height - size.height) / 2),
            width: size.width,
            height: size.height
        )
        let capsule = CGSize(
            width: max(bounds.width - Self.gap, textSize.width + 2 * Self.pillPadding),
            height: bounds.height - Self.verticalGap
        )
        for back in [pill, hover] {
            back.bounds = CGRect(origin: .zero, size: capsule)
            back.position = CGPoint(x: bounds.midX, y: bounds.midY)
            back.cornerRadius = capsule.height / 2
        }
    }

    private func pixel(_ value: CGFloat) -> CGFloat {
        (value * layer.contentsScale).rounded() / layer.contentsScale
    }

    // MARK: - Hover
    func setHovered(_ isHovered: Bool) {
        let opacity: Float = isHovered && cell?.current == false ? 1 : 0
        guard hover.opacity != opacity else { return }
        CATransaction.begin()
        CATransaction.setAnimationDuration(0.12)
        hover.opacity = opacity
        CATransaction.commit()
    }

    // MARK: - Selection
    /// The capsule: whole on the selection, shrunk and hidden on the other periods. It grows from that size when its
    /// period is selected and shrinks to it when another one is; it fades out over the first half of the shrinking and
    /// in over the second half of the growing, so it is gone while still half its size.
    private func setSelected(_ isSelected: Bool, animated: Bool) {
        let scale = isSelected ? 1 : Self.shrunk
        let opacity: Float = isSelected ? 1 : 0
        let fromScale = pill.presentation()?.value(forKeyPath: "transform.scale") as? CGFloat
        let fromOpacity = pill.presentation()?.opacity
        pill.removeAllAnimations()
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pill.transform = CATransform3DMakeScale(scale, scale, 1)
        pill.opacity = opacity
        if isSelected { hover.opacity = 0 }
        CATransaction.commit()
        guard animated else { return }
        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = fromScale ?? (isSelected ? Self.shrunk : 1)
        grow.toValue = scale
        grow.duration = Self.duration
        grow.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pill.add(grow, forKey: "pillScale")
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = fromOpacity ?? (isSelected ? 0 : 1)
        fade.toValue = opacity
        fade.duration = Self.duration / 2
        fade.timingFunction = CAMediaTimingFunction(name: isSelected ? .easeOut : .easeIn)
        if isSelected {
            fade.beginTime = CACurrentMediaTime() + Self.duration / 2
            fade.fillMode = .backwards
        }
        pill.add(fade, forKey: "pillOpacity")
    }

    // MARK: - Constants
    /// White does not stand out from the gold in either appearance.
    private static let onGold = NSColor.black.withAlphaComponent(0.85)
    /// The space between two neighbouring capsules, and over and under one.
    private static let gap: CGFloat = 6
    private static let verticalGap: CGFloat = 4
    /// The room between the text and the ends of its capsule.
    private static let pillPadding: CGFloat = 11
    /// How long the capsule takes to grow or shrink, and how small it is on a period that is not selected.
    private static let duration: CFTimeInterval = 0.25
    private static let shrunk: CGFloat = 0.2
}

// MARK: - Resolved
private extension NSColor {

    /// The color as it is in the current appearance. A text layer that gets the same string with the same dynamic color
    /// keeps what it drew, also when the appearance has changed since.
    var resolved: NSColor { NSColor(cgColor: cgColor) ?? self }
}
