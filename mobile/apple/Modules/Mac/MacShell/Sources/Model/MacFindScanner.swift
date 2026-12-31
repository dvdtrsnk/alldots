import AppKit
import WebKit

/// Where a match is on its page, in the coordinates of what scrolls it, so that it stays comparable while the page
/// scrolls.
@MainActor
struct MacFindPlace {

    weak var scrollView: NSScrollView?
    /// From the top of the scrolled content, or of the window for what does not scroll.
    let top: CGFloat
    let leading: CGFloat

    /// Whether this place comes after `other` as a page is read.
    func isAfter(_ other: MacFindPlace) -> Bool {
        if abs(top - other.top) > 4 { return top > other.top }
        return leading > other.leading + 1
    }
}

/// One piece of text on the page that holds what is searched for.
@MainActor
struct MacFindMatch {

    let place: MacFindPlace
    /// Where it is on the screen now; nil once its view is gone.
    let frame: () -> NSRect?
    let reveal: () -> Void
    let isShown: Bool
}

/// Reads the text of the views of a page: text views and fields of AppKit, and what SwiftUI draws, which it tells
/// through accessibility.
@MainActor
enum MacFindScanner {

    private static let limit = 500

    /// The matches of `query` under `root`, from the top of the page.
    static func matches(of query: String, in root: NSView?) -> [MacFindMatch] {
        guard let root, let window = root.window, !query.isEmpty else { return [] }
        var scan = Scan(query: query, window: window)
        scan.walkViews(root)
        scan.walkElements(root, depth: 0)
        return scan.matches.sorted { $1.place.isAfter($0.place) }
    }

    /// SwiftUI builds what it tells accessibility only once an assistive app asks the app for it, so the search asks
    /// the way such an app does. Returns what takes the request back, which leaves alone one that was there before.
    static func listen() -> () -> Void {
        // AppKit has no replacement for setting this attribute, so the message is sent by its name.
        let app: AnyObject = NSApp
        let name = "AXEnhancedUserInterface" as NSString
        let read = NSSelectorFromString("accessibilityAttributeValue:")
        let write = NSSelectorFromString("accessibilitySetValue:forAttribute:")
        guard app.responds(to: read), app.responds(to: write),
              (app.perform(read, with: name)?.takeUnretainedValue() as? Bool) != true
        else { return {} }
        _ = app.perform(write, with: NSNumber(value: true), with: name)
        return { _ = app.perform(write, with: NSNumber(value: false), with: name) }
    }

    /// Shows the next screen of `scroll`; false when it is at its end.
    static func pageDown(_ scroll: NSScrollView) -> Bool {
        guard let document = scroll.documentView else { return false }
        let clip = scroll.contentView
        let flipped = document.isFlipped
        let end = document.frame.height - clip.bounds.height + scroll.contentInsets.bottom
        let now = flipped ? clip.bounds.minY : document.frame.height - clip.bounds.maxY
        guard now < end - 1 else { return false }
        let next = min(now + max(clip.bounds.height * 0.7, 100), end)
        scrollTo(next, in: scroll)
        return true
    }

    static func scrollToTop(_ scroll: NSScrollView) { scrollTo(-scroll.contentInsets.top, in: scroll) }

    private static func scrollTo(_ offset: CGFloat, in scroll: NSScrollView) {
        guard let document = scroll.documentView else { return }
        let clip = scroll.contentView
        let top = document.isFlipped ? offset : document.frame.height - clip.bounds.height - offset
        clip.scroll(to: NSPoint(x: clip.bounds.minX, y: top))
        scroll.reflectScrolledClipView(clip)
    }

    // MARK: - Scan
    @MainActor
    private struct Scan {

        let query: String
        let window: NSWindow
        var matches: [MacFindMatch] = []
        /// The texts AppKit views already gave, so that accessibility does not give them again.
        private var covered: [NSRect] = []

        init(query: String, window: NSWindow) {
            self.query = query
            self.window = window
        }

        private func contains(_ text: String) -> Bool { text.localizedStandardContains(query) }

        mutating func walkViews(_ view: NSView) {
            guard !view.isHidden, view.alphaValue >= 0.05, matches.count < MacFindScanner.limit else { return }
            if let text = view as? NSTextView {
                add(text)
                return
            }
            if let field = view as? NSTextField {
                if contains(field.stringValue) { add(field) }
                covered.append(screenFrame(field))
                return
            }
            if view is WKWebView { return }
            view.subviews.forEach { walkViews($0) }
        }

        private mutating func add(_ text: NSTextView) {
            covered.append(screenFrame(text))
            guard let layout = text.layoutManager, let container = text.textContainer else { return }
            let string = text.string as NSString
            var from = 0
            while from < string.length, matches.count < MacFindScanner.limit {
                let range = string.range(
                    of: query, options: [.caseInsensitive, .diacriticInsensitive],
                    range: NSRange(location: from, length: string.length - from), locale: .current
                )
                guard range.location != NSNotFound, range.length > 0 else { return }
                from = NSMaxRange(range)
                let glyphs = layout.glyphRange(forCharacterRange: range, actualCharacterRange: nil)
                var rect = layout.boundingRect(forGlyphRange: glyphs, in: container)
                rect.origin.x += text.textContainerOrigin.x
                rect.origin.y += text.textContainerOrigin.y
                append(in: text, local: rect) { [weak text] in text?.scrollRangeToVisible(range) }
            }
        }

        private mutating func add(_ view: NSView) {
            append(in: view, local: view.bounds, scroll: nil)
        }

        private mutating func append(in view: NSView, local: NSRect, scroll: (() -> Void)?) {
            let scrollView = view.enclosingScrollView
            let screen = window.convertToScreen(view.convert(local, to: nil))
            let reveal: () -> Void = { [weak view] in
                guard let view else { return }
                view.scrollToVisible(local.insetBy(dx: 0, dy: -60))
                scroll?()
            }
            let frame: () -> NSRect? = { [weak view, window] in
                guard let view, view.window === window else { return nil }
                return window.convertToScreen(view.convert(local, to: nil))
            }
            append(screen: screen, scrollView: scrollView, frame: frame, reveal: reveal)
        }

        /// What SwiftUI draws itself, which has no view of its own. The deepest element with the text is the match.
        @discardableResult
        mutating func walkElements(_ element: AnyObject, depth: Int) -> Bool {
            guard depth < 60, matches.count < MacFindScanner.limit else { return false }
            if let view = element as? NSView {
                if view.isHidden || view.alphaValue < 0.05 || view is NSTextView || view is NSTextField
                    || view is WKWebView || view is NSScroller { return false }
            }
            var isFound = false
            // SwiftUI's elements answer these messages without declaring the protocol, so they are asked directly.
            for child in element.accessibilityChildren?() ?? []
            where walkElements(child as AnyObject, depth: depth + 1) {
                isFound = true
            }
            guard !isFound, !(element is NSScrollView) else { return isFound }
            let texts = ["accessibilityValue", "accessibilityLabel", "accessibilityTitle"].compactMap { name in
                text(of: element, told: Selector(name))
            }
            guard texts.contains(where: contains),
                  let frame = element.accessibilityFrame?(), frame.width > 2, frame.height > 2,
                  !covered.contains(where: { $0.insetBy(dx: -2, dy: -2).contains(frame) })
            else { return false }
            let scrollView = scrollView(around: element)
            let reveal: () -> Void = { [weak scrollView] in
                guard let scrollView, let document = scrollView.documentView, let window = scrollView.window
                else { return }
                let local = document.convert(window.convertFromScreen(frame), from: nil)
                document.scrollToVisible(local.insetBy(dx: 0, dy: -60))
            }
            // The element is read again when the page scrolls, so that the highlight follows it.
            let now: () -> NSRect? = { [weak element] in element?.accessibilityFrame?() }
            append(screen: frame, scrollView: scrollView, frame: now, reveal: reveal)
            return true
        }

        /// What `element` answers to `message`, when it is text.
        private func text(of element: AnyObject, told message: Selector) -> String? {
            guard element.responds(to: message) else { return nil }
            return element.perform(message)?.takeUnretainedValue() as? String
        }

        private mutating func append(
            screen: NSRect, scrollView: NSScrollView?, frame: @escaping () -> NSRect?, reveal: @escaping () -> Void
        ) {
            let local = window.convertFromScreen(screen)
            let top: CGFloat
            let leading: CGFloat
            var clip = window.frame
            if let scrollView, let document = scrollView.documentView {
                let inside = document.convert(local, from: nil)
                top = document.isFlipped ? inside.minY : document.frame.height - inside.maxY
                leading = inside.minX
                clip = window.convertToScreen(scrollView.convert(scrollView.bounds, to: nil))
            } else {
                top = -local.maxY
                leading = local.minX
            }
            matches.append(MacFindMatch(
                place: MacFindPlace(scrollView: scrollView, top: top, leading: leading), frame: frame, reveal: reveal,
                isShown: clip.intersects(screen)
            ))
        }

        private func screenFrame(_ view: NSView) -> NSRect {
            // The visible rect of a view that does not clip reaches beyond its bounds.
            window.convertToScreen(view.convert(view.visibleRect.intersection(view.bounds), to: nil))
        }

        private func scrollView(around element: AnyObject) -> NSScrollView? {
            var object: AnyObject? = element
            for _ in 0..<60 {
                if let view = object as? NSView { return view as? NSScrollView ?? view.enclosingScrollView }
                object = object?.accessibilityParent?() as AnyObject?
            }
            return nil
        }
    }
}
