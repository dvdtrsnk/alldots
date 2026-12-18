#if os(iOS)
import CoreKit
import DesignSystem
import SwiftUI

/// One period on a row of the axis, drawn by UIKit: its text, and behind the selected period a flat capsule in the deep
/// accent that grows and shrinks as the calendar's week strip draws its selected day. The day, month, quarter and year
/// of today's date are in gold, weekends greyed; the selected and today's period are a little bolder.
///
/// A row keeps a few of these and gives them new periods as it scrolls, so the number of views does not depend on how
/// many periods the row holds.
@MainActor
final class JournalAxisCellView: UIView {

    // MARK: - Properties
    private let label = UILabel()
    private let pill = CALayer()
    private(set) var cell: JournalAxisCell?
    /// The period was activated by accessibility, as a tap on it.
    var onActivate: (() -> Void)?

    // MARK: - Init
    override init(frame: CGRect) {
        super.init(frame: frame)
        pill.opacity = 0
        pill.transform = CATransform3DMakeScale(Self.shrunk, Self.shrunk, 1)
        layer.addSublayer(pill)
        label.textAlignment = .center
        label.numberOfLines = 1
        addSubview(label)
        isAccessibilityElement = true
        accessibilityTraits = .button
        let traits: [UITrait] = [UITraitPreferredContentSizeCategory.self, UITraitUserInterfaceStyle.self]
        registerForTraitChanges(traits, action: #selector(traitsChanged))
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { nil }

    // MARK: - Content
    /// Shows `cell`. When it is the period this view already showed, its capsule grows or shrinks to the new selection
    /// with `animated`; otherwise it is simply there.
    func configure(_ cell: JournalAxisCell, animated: Bool) {
        let wasSelected = self.cell?.current ?? false
        let isSame = self.cell?.id == cell.id && self.cell?.kind == cell.kind
        guard self.cell != cell else { return }
        self.cell = cell
        label.text = cell.title
        accessibilityLabel = cell.accessibilityTitle
        accessibilityIdentifier = cell.identifier
        accessibilityTraits = cell.current ? [.button, .selected] : .button
        refreshStyle()
        setSelected(cell.current, animated: animated && isSame && wasSelected != cell.current)
        setNeedsLayout()
    }

    @objc
    private func traitsChanged() {
        refreshStyle()
    }

    override func accessibilityActivate() -> Bool {
        onActivate?()
        return onActivate != nil
    }

    // MARK: - Layout
    override func layoutSubviews() {
        super.layoutSubviews()
        label.sizeToFit()
        let textWidth = label.bounds.width
        let pillWidth = max(bounds.width - Self.gap, textWidth + 2 * Self.pillPadding)
        let pillHeight = bounds.height - Self.gap
        label.center = CGPoint(x: bounds.midX, y: bounds.midY)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pill.bounds = CGRect(x: 0, y: 0, width: pillWidth, height: pillHeight)
        pill.position = CGPoint(x: bounds.midX, y: bounds.midY)
        pill.cornerRadius = pillHeight / 2
        CATransaction.commit()
    }

    // MARK: - Style
    private func refreshStyle() {
        guard let cell else { return }
        let category = traitCollection.preferredContentSizeCategory
        let capped = category > .extraExtraLarge ? UIContentSizeCategory.extraExtraLarge : category
        let base = UIFont.preferredFont(
            forTextStyle: cell.kind == .year ? .title3 : .subheadline,
            compatibleWith: UITraitCollection(preferredContentSizeCategory: capped)
        )
        let isEmphasized = cell.current || cell.today
        label.font = .systemFont(ofSize: base.pointSize, weight: isEmphasized ? .semibold : .regular)
        if cell.current {
            label.textColor = .white
        } else if cell.today {
            label.textColor = UIColor(Theme.Colors.today)
        } else if cell.kind == .day && cell.weekday > 5 {
            label.textColor = UIColor(Theme.Colors.secondaryText)
        } else {
            label.textColor = .label
        }
        // As the calendar's week strip: the selected period is in gold when it holds today, in the accent otherwise.
        let fill = cell.today ? Theme.Colors.today : Theme.Colors.selection
        pill.backgroundColor = UIColor(fill).resolvedColor(with: traitCollection).cgColor
        setNeedsLayout()
    }

    /// The capsule: whole on the selection, shrunk and hidden on the other periods. It grows from that size when its
    /// period is selected and shrinks to it when another one is; it fades out over the first half of the shrinking and
    /// in over the second half of the growing, so it is gone while still half its size.
    private func setSelected(_ isSelected: Bool, animated: Bool) {
        let scale = isSelected ? 1 : Self.shrunk
        let opacity: Float = isSelected ? 1 : 0
        let restScale: CGFloat = isSelected ? Self.shrunk : 1
        let restOpacity: Float = isSelected ? 0 : 1
        let drawnScale = pill.presentation()?.value(forKeyPath: "transform.scale") as? CGFloat
        let fromScale = drawnScale ?? restScale
        let fromOpacity = pill.presentation()?.opacity ?? restOpacity
        pill.removeAnimation(forKey: Self.scaleKey)
        pill.removeAnimation(forKey: Self.opacityKey)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        pill.transform = CATransform3DMakeScale(scale, scale, 1)
        pill.opacity = opacity
        CATransaction.commit()
        guard animated, window != nil else { return }
        let grow = CABasicAnimation(keyPath: "transform.scale")
        grow.fromValue = fromScale
        grow.toValue = scale
        grow.duration = Self.duration
        grow.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pill.add(grow, forKey: Self.scaleKey)
        let fade = CABasicAnimation(keyPath: "opacity")
        fade.fromValue = fromOpacity
        fade.toValue = opacity
        fade.duration = Self.duration / 2
        if isSelected {
            fade.beginTime = CACurrentMediaTime() + Self.duration / 2
            fade.fillMode = .backwards
            fade.timingFunction = CAMediaTimingFunction(name: .easeOut)
        } else {
            fade.timingFunction = CAMediaTimingFunction(name: .easeIn)
        }
        pill.add(fade, forKey: Self.opacityKey)
    }

    // MARK: - Constants
    private static let scaleKey = "pillScale"
    private static let opacityKey = "pillOpacity"
    /// The space between two neighbouring pills.
    private static let gap: CGFloat = 6
    /// The room between the text and the ends of its capsule.
    private static let pillPadding: CGFloat = 12
    /// How long the capsule takes to grow or shrink, and how small it is on a period that is not selected: as the
    /// calendar's week strip.
    private static let duration: CFTimeInterval = 0.25
    private static let shrunk: CGFloat = 0.2
}
#endif
