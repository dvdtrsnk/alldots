import SwiftUI

/// How fast the page under a dragged row scrolls while the finger is held near its top or bottom edge: not at all
/// outside a band of `zone` points along each edge of the visible part of the page, and faster the deeper the finger
/// is in it, up to `fastest` points a second at the edge and past it.
enum EdgeScroll {

    static let zone: CGFloat = 60
    static let fastest: CGFloat = 900

    /// Points a second, negative upwards, for a finger at `finger` on a page visible from `top` to `bottom`.
    static func speed(at finger: CGFloat, top: CGFloat, bottom: CGFloat) -> CGFloat {
        let upward = (top + zone - finger) / zone
        let downward = (finger - bottom + zone) / zone
        if upward > 0 { return -fastest * min(upward, 1) * min(upward, 1) }
        if downward > 0 { return fastest * min(downward, 1) * min(downward, 1) }
        return 0
    }
}

#if os(iOS)
    /// Scrolls the scroll view around a held row while the finger stays near its top or bottom edge, once the finger
    /// has moved along the page, and reports the finger again (`report`) as the rows pass under it.
    @MainActor
    final class EdgeScroller: NSObject {

        /// Reports where the finger is now, in the space the gesture reports in.
        var report: (@MainActor () -> Void)?

        private weak var recognizer: UIGestureRecognizer?
        private weak var page: UIScrollView?
        /// Where the finger was when the hold began, in window coordinates.
        private var start: CGPoint?
        private var moved = false
        private var link: CADisplayLink?

        /// How far along the page the finger goes before the page may scroll; a row held still near an edge stays.
        private static let moveThreshold: CGFloat = 8

        func began(_ recognizer: UIGestureRecognizer) {
            self.recognizer = recognizer
            start = recognizer.location(in: nil)
            moved = false
            page = Self.page(around: recognizer.view)
        }

        /// The finger moved: the page starts scrolling when it is near an edge.
        func follow() {
            guard let recognizer, let start else { return }
            if abs(recognizer.location(in: nil).y - start.y) > Self.moveThreshold { moved = true }
            guard moved, link == nil, speed() != 0 else { return }
            let link = CADisplayLink(target: self, selector: #selector(step))
            link.add(to: .main, forMode: .common)
            self.link = link
        }

        func stop() {
            link?.invalidate()
            link = nil
            start = nil
            report = nil
        }

        @objc
        private func step(_ link: CADisplayLink) {
            let speed = speed()
            guard speed != 0, let page else {
                link.invalidate()
                self.link = nil
                return
            }
            let lowest = -page.adjustedContentInset.top
            let highest = max(lowest, page.contentSize.height + page.adjustedContentInset.bottom - page.bounds.height)
            let step = speed * CGFloat(link.targetTimestamp - link.timestamp)
            let offset = min(max(page.contentOffset.y + step, lowest), highest)
            guard offset != page.contentOffset.y else { return }
            page.contentOffset.y = offset
            report?()
        }

        private func speed() -> CGFloat {
            guard let page, let recognizer else { return 0 }
            let frame = page.convert(page.bounds, to: nil)
            return EdgeScroll.speed(
                at: recognizer.location(in: nil).y,
                top: frame.minY + page.adjustedContentInset.top,
                bottom: frame.maxY - page.adjustedContentInset.bottom
            )
        }

        /// The scroll view the held row moves in: the view the gesture is on or the nearest one around it, or, for a
        /// gesture on a whole list, the first one inside it, that has more to show along the page than fits.
        private static func page(around view: UIView?) -> UIScrollView? {
            var ancestor = view
            while let current = ancestor {
                if let page = current as? UIScrollView, scrollsAlongThePage(page) { return page }
                ancestor = current.superview
            }
            var queue = view.map { [$0] } ?? []
            while !queue.isEmpty {
                let current = queue.removeFirst()
                if let page = current as? UIScrollView, scrollsAlongThePage(page) { return page }
                queue += current.subviews
            }
            return nil
        }

        private static func scrollsAlongThePage(_ page: UIScrollView) -> Bool {
            let insets = page.adjustedContentInset
            return page.contentSize.height + insets.top + insets.bottom > page.bounds.height
        }
    }
#endif
