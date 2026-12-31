import AppKit
import SwiftUI

/// How far the bars of the window lie over a place, measured from the edges of the window.
struct MacBarInsets: Equatable {

    /// The height of the tab strip.
    var top: CGFloat = 0
    /// The width of the sidebar, where the place reaches under it.
    var leading: CGFloat = 0
}

/// Shows one page of a place and keeps the others it showed mounted behind it, each in a hosting view of its own that
/// is hidden: a page shown again is there at once with its scroll, its selection and what was typed.
struct MacPagesHost<Page: View>: NSViewRepresentable {

    // MARK: - Dependencies
    /// The page in front, or nil to show none.
    let entry: MacPageEntry?
    /// The pages to keep; a page that is not among them is let go.
    let keep: Set<UUID>
    /// The views of the pages, shared by the places a page can move between; nil for a place of its own.
    var views: MacPageViews?
    /// The bars over the place, which its pages scroll under.
    var bars: MacBarInsets
    /// What two fingers moved to the side do; nil for a direction with nothing there.
    let swipe: (MacSwipe.Direction) -> (() -> Void)?
    /// Whether the pages may hold the keyboard: not those of a pane the person does not work in.
    var holdsKeyboard = true
    /// Told when the person clicks into the pages.
    var clicked: (@MainActor () -> Void)?
    /// Gives the view of the pages once it is made.
    var made: (@MainActor (MacPagesView) -> Void)?
    @ViewBuilder let page: (MacPageEntry) -> Page

    // MARK: - NSViewRepresentable
    func makeNSView(context: Context) -> MacPagesView {
        let view = views.map { MacPagesView(views: $0) } ?? MacPagesView()
        made?(view)
        return view
    }

    func updateNSView(_ view: MacPagesView, context: Context) {
        view.swipeAction = swipe
        view.bars = bars
        view.show(entry, keep: keep) { NSHostingView(rootView: page($0)) }
        view.clicked = clicked
        view.holdsKeyboard = holdsKeyboard
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: MacPagesView, context: Context) -> CGSize? {
        proposal.replacingUnspecifiedDimensions(by: CGSize(width: 400, height: 400))
    }
}

// MARK: - Animatable
/// The page follows the sidebar while it comes and goes.
extension MacPagesHost: Animatable {

    nonisolated var animatableData: CGFloat {
        get { bars.leading }
        set { bars.leading = newValue }
    }
}

/// The views of pages that are mounted, each with what had the keyboard when it went behind. A view lies in the place
/// that showed it last; a place that shows it takes it over with everything it holds.
@MainActor
final class MacPageViews {

    fileprivate struct Mounted {

        let view: NSView
        /// What had the keyboard when the page went behind, or when its pane lost it to another.
        weak var responder: NSResponder?
    }

    fileprivate var pages: [UUID: Mounted] = [:]
    /// The pages in front of some place, which are not let go.
    fileprivate var fronts: [ObjectIdentifier: UUID] = [:]

    fileprivate func letGo(of keep: Set<UUID>) {
        let kept = keep.union(fronts.values)
        for (id, page) in pages where !kept.contains(id) {
            page.view.removeFromSuperview()
            pages[id] = nil
        }
    }
}

/// The pages of one place. Only the one in front is laid out, so resizing the window costs one page.
final class MacPagesView: NSView {

    // MARK: - Properties
    private let views: MacPageViews
    private var front: UUID?
    var bars = MacBarInsets() {
        didSet { if bars != oldValue { needsLayout = true } }
    }
    var swipeAction: (MacSwipe.Direction) -> (() -> Void)? = { _ in nil }
    private var swipe: MacSwipe?
    private var arrow: MacSwipeArrow?
    private var monitor: Any?
    private var clicks: Any?
    var clicked: (@MainActor () -> Void)? { didSet { followClicks() } }
    var holdsKeyboard = true { didSet { if holdsKeyboard != oldValue { passKeyboard() } } }
    /// Whether a page is in front here.
    var showsPage: Bool { front != nil }

    // MARK: - Init
    convenience init() { self.init(views: MacPageViews()) }

    init(views: MacPageViews) {
        self.views = views
        super.init(frame: .zero)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// The view of the page `id` while it lies here; another place may have taken it over.
    private func view(of id: UUID?) -> NSView? {
        guard let id, let view = views.pages[id]?.view, view.superview === self else { return nil }
        return view
    }

    // MARK: - Methods
    func show(_ entry: MacPageEntry?, keep: Set<UUID>, make: (MacPageEntry) -> NSView) {
        // Only a change of its page makes a place take a view: a pane on its way out is still told its old page, and
        // must not take it back from the one it has moved to.
        if entry?.id != front {
            hideFront()
            front = entry?.id
            if let entry { bringForward(entry, make: make) }
        }
        views.fronts[ObjectIdentifier(self)] = front
        views.letGo(of: keep)
    }

    // MARK: - NSView
    override var isFlipped: Bool { true }

    /// The strip stands where the title bar is, so the pages take their insets from `bars` alone. The title bar's own
    /// would be there in a window and not in full screen, and AppKit does not lay a view out when it changes.
    override var safeAreaInsets: NSEdgeInsets { NSEdgeInsets() }

    override func layout() {
        super.layout()
        // A place that is closing has no width; its page keeps the layout it had.
        guard bounds.width > 1, bounds.height > 1, let view = view(of: front) else { return }
        place(view)
    }

    /// Has the scroll views in the page pass on the moves to the side they do not scroll by themselves.
    override func wantsScrollEventsForSwipeTracking(on axis: NSEvent.GestureAxis) -> Bool { axis == .horizontal }

    override func scrollWheel(with event: NSEvent) {
        guard event.phase == .began, NSEvent.isSwipeTrackingFromScrollEventsEnabled else {
            return super.scrollWheel(with: event)
        }
        // A scroll view passes on only the first event, so the rest of the gesture is read before it is sent anywhere.
        swipe = MacSwipe()
        follow(event)
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            MainActor.assumeIsolated { self?.follow(event) ?? false } ? nil : event
        }
    }

    override func viewWillMove(toWindow window: NSWindow?) {
        super.viewWillMove(toWindow: window)
        if window == nil {
            endSwipe(goes: false)
            stopFollowingClicks()
            views.fronts[ObjectIdentifier(self)] = nil
        }
    }

    override func viewDidMoveToWindow() {
        super.viewDidMoveToWindow()
        if window != nil { followClicks() }
    }

    // MARK: - Focus
    private func followClicks() {
        guard clicked != nil, window != nil else { return stopFollowingClicks() }
        guard clicks == nil else { return }
        clicks = NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] event in
            MainActor.assumeIsolated { self?.follow(click: event) }
            return event
        }
    }

    private func stopFollowingClicks() {
        clicks.map(NSEvent.removeMonitor)
        clicks = nil
    }

    /// What floats over the pages, such as the sidebar, takes its clicks itself.
    private func follow(click event: NSEvent) {
        guard let window, event.window === window, !isHiddenOrHasHiddenAncestor, let content = window.contentView,
              let hit = content.hitTest(content.superview?.convert(event.locationInWindow, from: nil)
                  ?? event.locationInWindow),
              hit.isDescendant(of: self)
        else { return }
        clicked?()
    }

    private func passKeyboard() {
        guard let window else { return }
        if holdsKeyboard {
            // A click that brought the pane to the front has put the keyboard where it was aimed.
            guard window.firstResponder === window, let front, view(of: front) != nil,
                  let responder = views.pages[front]?.responder
            else { return }
            window.makeFirstResponder(responder)
        } else if let owner = window.keyboardOwner, owner.isDescendant(of: self) {
            if let front { views.pages[front]?.responder = owner }
            window.makeFirstResponder(nil)
        }
    }

    // MARK: - Swipe
    /// Takes one event of the gesture; true when it belongs to a swipe, so that nothing else scrolls by it.
    @discardableResult
    private func follow(_ event: NSEvent) -> Bool {
        let isSwipe = swipe?.direction != nil
        guard event.momentumPhase.isEmpty, !event.phase.contains(.cancelled) else {
            endSwipe(goes: false)
            return isSwipe
        }
        if event.phase == .ended {
            endSwipe(goes: true)
            return isSwipe
        }
        // The way of the fingers, also where the content moves against them.
        let sign: CGFloat = event.isDirectionInvertedFromDevice ? 1 : -1
        swipe?.move(CGSize(width: event.scrollingDeltaX * sign, height: event.scrollingDeltaY * sign)) {
            swipeAction($0) != nil
        }
        if swipe?.isScroll == true { endSwipe(goes: false) }
        showArrow()
        return swipe?.direction != nil
    }

    private func showArrow() {
        guard let swipe, let direction = swipe.direction else { return }
        let arrow = arrow ?? MacSwipeArrow(direction)
        if self.arrow == nil {
            self.arrow = arrow
            addSubview(arrow)
        }
        arrow.show(swipe.progress, in: clearOfBars)
    }

    private func endSwipe(goes: Bool) {
        let ended = swipe
        swipe = nil
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        if let arrow {
            self.arrow = nil
            NSAnimationContext.runAnimationGroup {
                $0.duration = 0.15
                arrow.animator().alphaValue = 0
            } completionHandler: { arrow.removeFromSuperview() }
        }
        if goes, let direction = ended?.direction, ended?.progress == 1 { swipeAction(direction)?() }
    }

    // MARK: - Bars
    /// Lays a page over the whole place and tells it where the bars are.
    private func place(_ view: NSView) {
        if view.frame != bounds { view.frame = bounds }
        let insets = view.additionalSafeAreaInsets
        // Setting them lays the page out, also when they are the same.
        if (insets.top, insets.left) != (bars.top, bars.leading) {
            view.additionalSafeAreaInsets = NSEdgeInsets(top: bars.top, left: bars.leading, bottom: 0, right: 0)
        }
    }

    private var clearOfBars: NSRect {
        NSRect(
            x: bars.leading, y: bars.top, width: bounds.width - bars.leading, height: bounds.height - bars.top
        )
    }

    // MARK: - Private
    private func hideFront() {
        guard let front, let view = view(of: front) else { return }
        if let owner = window?.keyboardOwner, owner.isDescendant(of: view) {
            views.pages[front]?.responder = owner
            window?.makeFirstResponder(nil)
        }
        view.isHidden = true
    }

    private func bringForward(_ entry: MacPageEntry, make: (MacPageEntry) -> NSView) {
        if let page = views.pages[entry.id] {
            if page.view.superview !== self { addSubview(page.view) }
            if bounds.width > 1, bounds.height > 1 { place(page.view) }
            page.view.isHidden = false
            if let responder = page.responder { window?.makeFirstResponder(responder) }
        } else {
            let view = make(entry)
            addSubview(view)
            place(view)
            views.pages[entry.id] = MacPageViews.Mounted(view: view)
        }
        needsLayout = true
    }
}
