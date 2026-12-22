import AppKit
import MacKit
import SwiftUI

/// Shows one page of a place and keeps the others it showed mounted behind it, each in a hosting view of its own that
/// is hidden: a page shown again is there at once with its scroll, its selection and what was typed.
struct MacPagesHost<Page: View>: NSViewRepresentable {

    // MARK: - Dependencies
    /// The page in front, or nil to show none.
    let entry: MacPageEntry?
    /// The pages to keep; a page that is not among them is let go.
    let keep: Set<UUID>
    /// What two fingers moved to the side do; nil for a direction with nothing there.
    let swipe: (MacSwipe.Direction) -> (() -> Void)?
    @ViewBuilder let page: (MacPageEntry) -> Page

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> MacPagesView { MacPagesView() }

    func updateNSView(_ view: MacPagesView, context: Context) {
        view.swipeAction = swipe
        view.show(entry, keep: keep) { NSHostingView(rootView: page($0)) }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacPagesView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 400, height: 400))
    }
}

/// The pages of one place. Only the one in front is laid out, so resizing the window costs one page.
final class MacPagesView: NSView {

    // MARK: - Page
    private struct Mounted {

        let view: NSView
        /// What had the keyboard when the page went behind.
        weak var responder: NSResponder?
    }

    // MARK: - Properties
    private var pages: [UUID: Mounted] = [:]
    private var front: UUID?
    var swipeAction: (MacSwipe.Direction) -> (() -> Void)? = { _ in nil }
    private var swipe: MacSwipe?
    private var arrow: MacSwipeArrow?

    // MARK: - Methods
    func show(_ entry: MacPageEntry?, keep: Set<UUID>, make: (MacPageEntry) -> NSView) {
        if entry?.id != front {
            hideFront()
            front = entry?.id
            if let entry { bringForward(entry, make: make) }
        }
        for (id, page) in pages where id != front && !keep.contains(id) {
            page.view.removeFromSuperview()
            pages[id] = nil
        }
    }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    override func layout() {
        super.layout()
        // A place that is closing has no width; its page keeps the layout it had.
        guard bounds.width > 1, bounds.height > 1, let front, let view = pages[front]?.view else { return }
        if view.frame != bounds { view.frame = bounds }
    }

    /// Has the scroll views in the page pass on the moves to the side they do not scroll by themselves.
    override func wantsScrollEventsForSwipeTracking(on axis: NSEvent.GestureAxis) -> Bool { axis == .horizontal }

    override func scrollWheel(with event: NSEvent) {
        guard NSEvent.isSwipeTrackingFromScrollEventsEnabled, event.momentumPhase.isEmpty, !event.phase.isEmpty else {
            return super.scrollWheel(with: event)
        }
        switch event.phase {
        case .began, .mayBegin: swipe = MacSwipe()
        case .ended: endSwipe(goes: true)
        case .cancelled: endSwipe(goes: false)
        default: break
        }
        guard swipe != nil else { return }
        // The way of the fingers, also where the content moves against them.
        let sign: CGFloat = event.isDirectionInvertedFromDevice ? 1 : -1
        swipe?.move(CGSize(width: event.scrollingDeltaX * sign, height: event.scrollingDeltaY * sign)) {
            swipeAction($0) != nil
        }
        showArrow()
    }

    // MARK: - Swipe
    private func showArrow() {
        guard let swipe, let direction = swipe.direction else { return }
        let arrow = arrow ?? MacSwipeArrow(direction)
        if self.arrow == nil {
            self.arrow = arrow
            addSubview(arrow)
        }
        arrow.show(swipe.progress, in: bounds)
    }

    private func endSwipe(goes: Bool) {
        let ended = swipe
        swipe = nil
        if let arrow {
            self.arrow = nil
            NSAnimationContext.runAnimationGroup {
                $0.duration = 0.15
                arrow.animator().alphaValue = 0
            } completionHandler: { arrow.removeFromSuperview() }
        }
        if goes, let direction = ended?.direction, ended?.progress == 1 { swipeAction(direction)?() }
    }

    // MARK: - Private
    private func hideFront() {
        guard let front, let page = pages[front] else { return }
        if let responder = window?.firstResponder as? NSView, responder.isDescendant(of: page.view) {
            // The editor a text field shares with the others leaves it, so the field itself is asked again.
            let editor = (responder as? NSTextView).flatMap { $0.isFieldEditor ? $0.delegate as? NSView : nil }
            pages[front]?.responder = editor ?? responder
            window?.makeFirstResponder(nil)
        }
        page.view.isHidden = true
    }

    private func bringForward(_ entry: MacPageEntry, make: (MacPageEntry) -> NSView) {
        if let page = pages[entry.id] {
            page.view.isHidden = false
            if let responder = page.responder { window?.makeFirstResponder(responder) }
        } else {
            let view = make(entry)
            view.frame = bounds
            addSubview(view)
            pages[entry.id] = Mounted(view: view)
        }
        needsLayout = true
    }
}
