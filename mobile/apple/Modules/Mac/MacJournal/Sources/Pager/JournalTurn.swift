import CoreGraphics
import CoreKit

/// The way the page moves to another period: sideways to one of the same kind, as a swipe turns it, and along the
/// levels of the axis to one of another kind. A longer period comes down from above, as the axis has the longer ones
/// above the shorter, and a shorter one comes up from below.
enum JournalTurnWay: Equatable {

    case earlier, later, longer, shorter

    // MARK: - Init
    /// The way from `old` to `new`; nil when they are the same period.
    init?(from old: JournalSelection, to new: JournalSelection) {
        if old.kind != new.kind {
            self = new.kind.level > old.kind.level ? .longer : .shorter
        } else if old.start != new.start {
            self = new.start > old.start ? .later : .earlier
        } else {
            return nil
        }
    }

    // MARK: - Properties
    /// The side the new page comes from: `1` from the trailing edge or from below, `-1` from the other one.
    var side: Int {
        switch self {
        case .later, .shorter: 1
        case .earlier, .longer: -1
        }
    }

    var isSideways: Bool { self == .earlier || self == .later }

    /// Where the new page lies, beside a page of `size`, before it comes.
    func start(in size: CGSize) -> CGPoint {
        isSideways
            ? CGPoint(x: CGFloat(side) * size.width, y: 0)
            : CGPoint(x: 0, y: CGFloat(side) * size.height)
    }
}

/// When a swipe turns the page.
enum JournalSwipeRule {

    /// How far the fingers have to take the page, as a share of its width, and the widest page that share is taken of:
    /// fingers on a trackpad do not go further in a wide window.
    private static let share: CGFloat = 0.35
    private static let widest: CGFloat = 500
    /// How fast a flick has to be, in points a second.
    private static let flick: CGFloat = 500
    /// How far ahead, in seconds, fingers that caught a turn carry the pages on at their speed.
    private static let projection: CGFloat = 0.12

    /// The turn that fingers which lift with the page moved by `offset` at `speed` ask for: `1` to the next period
    /// (the page moved left), `-1` to the one before, nil to spring back. It turns past `share` of the width, or after
    /// a flick the way the page moved.
    static func steps(offset: CGFloat, width: CGFloat, speed: CGFloat) -> Int? {
        guard width > 0, offset != 0 else { return nil }
        let isFar = abs(offset) > min(width, widest) * share
        let isFlick = abs(speed) > flick && offset * speed > 0
        guard isFar || isFlick else { return nil }
        return offset < 0 ? 1 : -1
    }

    /// The same for fingers that caught a turn under way: the page the pages come to rest on once the speed has carried
    /// them on.
    /// A flick turns on, however wide the page.
    static func steps(caught offset: CGFloat, width: CGFloat, speed: CGFloat) -> Int? {
        guard width > 0 else { return nil }
        if abs(speed) > flick { return speed < 0 ? 1 : -1 }
        let steps = Int(max(-1, min(1, (-(offset + speed * projection) / width).rounded())))
        return steps == 0 ? nil : steps
    }
}
