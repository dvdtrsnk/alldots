import AppKit

/// The cursor of normal mode over the elements of a window, with no text under the keyboard: `h j k l` move it, Return
/// presses what it stands on.
@MainActor
final class MacVimScreen {

    // MARK: - State
    private(set) var current: MacVimElement?
    private weak var window: NSWindow?
    private var count: Int?
    private var isAfterG = false

    /// Gives the keyboard to a place to write in; `atEnd` puts the caret behind its text.
    var enter: @MainActor (NSView, NSWindow, MacVimInsertPlace?) -> Void = { _, _, _ in }

    /// Puts the caret into a document the cursor moved onto, at its first line or, from below, its last.
    var enterDocument: @MainActor (NSTextView, NSWindow, Bool) -> Void = { _, _, _ in }

    var pending: String { (count.map(String.init) ?? "") + (isAfterG ? "g" : "") }

    // MARK: - Methods
    func forget() {
        current = nil
        count = nil
        isAfterG = false
    }

    /// Puts the cursor on the element around `frame`, as when it leaves a text.
    func select(around frame: NSRect, in window: NSWindow, moving direction: MacVimDirection?) {
        self.window = window
        let elements = MacVimElement.collect(in: window)
        let own = elements.indices
            .filter { elements[$0].frame.insetBy(dx: -4, dy: -4).contains(frame.center) }
            .min { elements[$0].frame.area < elements[$1].frame.area }
        current = own.map { elements[$0] } ?? elements.min {
            $0.frame.center.distance(to: frame.center) < $1.frame.center.distance(to: frame.center)
        }
        if let direction { move(direction, times: 1) }
    }

    /// The frame of the cursor in the coordinates of its window, kept on its element while the page changes.
    func ring(in window: NSWindow) -> NSRect? {
        guard window === self.window, current != nil else { return nil }
        refresh(in: window)
        guard let current else { return nil }
        let frame = current.currentFrame
        guard frame.width > 0, window.frame.intersects(frame) else { return nil }
        return window.convertFromScreen(frame)
    }

    /// Answers whether the key was the cursor's.
    func handle(_ key: MacVimKey, in window: NSWindow) -> Bool {
        if window !== self.window {
            forget()
            self.window = window
        }
        if key.isControl { return handleControl(key, in: window) }
        if isAfterG { return handleAfterG(key, in: window) }
        if let digit = key.character?.wholeNumberValue, key.character?.isASCII == true, count != nil || digit > 0 {
            count = min((count ?? 0) * 10 + digit, 999)
            return true
        }
        let times = count
        count = nil
        switch key.code {
        case .left: return move(.left, times: times ?? 1)
        case .down: return move(.down, times: times ?? 1)
        case .up: return move(.up, times: times ?? 1)
        case .right: return move(.right, times: times ?? 1)
        case .return: return activate(in: window, doubled: false)
        case .escape:
            isAfterG = false
            return false
        case .character(let character): return handle(character, times: times, in: window)
        case .backspace, .deleteForward, .tab, .space, .home, .end, .pageUp, .pageDown: return false
        }
    }

    private func handle(_ character: Character, times: Int?, in window: NSWindow) -> Bool {
        if let direction = Self.directions[character] { return move(direction, times: times ?? 1) }
        switch character {
        case "G": return jump(last: true, in: window)
        case "g":
            isAfterG = true
            return true
        case "i": return type(.here, in: window)
        case "a": return type(.lineEnd, in: window)
        case "I": return type(.lineFirstNonBlank, in: window)
        case "A": return type(.lineEnd, in: window)
        case "o": return activate(in: window, doubled: true)
        case "m": return showMenu()
        case "H": return MacShortcutStore.shared.shortcut(.back).map { press($0, in: window) } ?? false
        case "L": return MacShortcutStore.shared.shortcut(.forward).map { press($0, in: window) } ?? false
        case "u": return press(MacShortcut("z"), in: window)
        case "/", ":": return MacShortcutStore.shared.shortcut(.search).map { press($0, in: window) } ?? false
        default: return false
        }
    }

    private func handleControl(_ key: MacVimKey, in window: NSWindow) -> Bool {
        switch key.code {
        case .character("d"): scroll(by: 0.5, in: window)
        case .character("u"): scroll(by: -0.5, in: window)
        case .character("f"): scroll(by: 0.9, in: window)
        case .character("b"): scroll(by: -0.9, in: window)
        case .character("r"): press(MacShortcut("z", [.command, .shift]), in: window)
        default: false
        }
    }

    private func handleAfterG(_ key: MacVimKey, in window: NSWindow) -> Bool {
        isAfterG = false
        count = nil
        switch key.character {
        case "g": return jump(last: false, in: window)
        case "t": return send(Self.tab, .control, to: window)
        case "T": return send(Self.tab, [.control, .shift], to: window)
        default: return key.code == .escape
        }
    }

    private static let directions: [Character: MacVimDirection] = ["h": .left, "j": .down, "k": .up, "l": .right]

    // MARK: - Moving
    /// Finds the current element among what is on the screen now.
    private func refresh(in window: NSWindow) {
        guard let current else { return }
        let elements = MacVimElement.collect(in: window)
        if let same = elements.first(where: { $0.object === current.object }) {
            self.current = same
            return
        }
        // The page was made anew: the same element by name, or whatever stands where the cursor was.
        let named = current.name.isEmpty ? [] : elements.filter { $0.name == current.name && $0.role == current.role }
        let candidates = named.isEmpty ? elements.filter(\.isShown) : named
        self.current = candidates.min {
            $0.frame.center.distance(to: current.frame.center) < $1.frame.center.distance(to: current.frame.center)
        }
    }

    /// Where the cursor shows first: a part with moves of its own, else the first control of the page beside the
    /// sidebar.
    private func start(of elements: [MacVimElement]) -> MacVimElement? {
        if let scope = elements.first(where: { $0.scope != nil }) { return scope }
        let shown = elements.filter(\.isShown)
        let chrome = ["sidebar", "tab", "page."]
        let page = shown.filter { element in !chrome.contains { element.name.hasPrefix($0) } }
        let candidates = page.isEmpty ? shown : page
        return MacVimElement.first(of: candidates, last: false).map { candidates[$0] }
    }

    @discardableResult
    private func move(_ direction: MacVimDirection, times: Int) -> Bool {
        guard let window else { return false }
        if current == nil {
            current = start(of: MacVimElement.collect(in: window))
            // The first press shows the cursor; a part with moves of its own takes it at once.
            guard current?.scope != nil else {
                reveal()
                return current != nil
            }
        } else {
            refresh(in: window)
        }
        for _ in 0..<times {
            if let scope = current?.scope, scope.vimMove(direction) { continue }
            guard step(direction, in: window) else { break }
            if let document = current?.object as? MacVimTextHost {
                reveal()
                enterDocument(document, window, direction == .up)
                return true
            }
        }
        reveal()
        return true
    }

    private func step(_ direction: MacVimDirection, in window: NSWindow) -> Bool {
        guard let current else { return false }
        let frame = current.currentFrame
        let elements = MacVimElement.collect(in: window).filter {
            $0.object !== current.object && Self.isReachable($0, direction, from: current, frame)
        }
        if let index = MacVimElement.target(from: frame, direction, in: elements.map(\.frame)) {
            self.current = elements[index]
            return true
        }
        if let across = Self.pane(from: current, frame, direction, in: elements) {
            self.current = across
            return true
        }
        // A lazy list has no rows out of sight: scroll it and look again.
        guard direction == .up || direction == .down, let scrollView = current.scrollView,
              Self.scroll(scrollView, by: direction == .down ? 120 : -120) else { return false }
        scrollView.window?.layoutIfNeeded()
        let moved = current.currentFrame
        let next = MacVimElement.collect(in: window).filter { Self.isReachable($0, direction, from: current, moved) }
        guard let index = MacVimElement.target(from: moved, direction, in: next.map(\.frame)) else { return true }
        self.current = next[index]
        return true
    }

    /// `j` and `k` stay in their pane: they leave what scrolls with the current element only for what is straight
    /// below or above it.
    private static func isReachable(
        _ element: MacVimElement, _ direction: MacVimDirection, from current: MacVimElement, _ frame: NSRect
    ) -> Bool {
        guard direction == .up || direction == .down, element.scrollView !== current.scrollView else { return true }
        return element.frame.minX < frame.maxX && element.frame.maxX > frame.minX
    }

    /// `h` and `l` with nothing in their row cross to the pane beside: what scrolls apart from the current element and
    /// lies wholly on that side, the nearest in height.
    private static func pane(
        from current: MacVimElement, _ frame: NSRect, _ direction: MacVimDirection, in elements: [MacVimElement]
    ) -> MacVimElement? {
        guard direction == .left || direction == .right else { return nil }
        return elements
            .filter { element in
                element.scrollView !== current.scrollView && element.isShown
                    && (direction == .right ? element.frame.minX >= frame.maxX : element.frame.maxX <= frame.minX)
            }
            .min { abs($0.frame.midY - frame.midY) < abs($1.frame.midY - frame.midY) }
    }

    private func jump(last: Bool, in window: NSWindow) -> Bool {
        refresh(in: window)
        var elements = MacVimElement.collect(in: window)
        // Within the scroll view of the cursor, so `G` is the end of the list and not of the window.
        if let scrollView = current?.scrollView {
            let distance = last ? CGFloat.greatestFiniteMagnitude / 2 : -CGFloat.greatestFiniteMagnitude / 2
            _ = Self.scroll(scrollView, by: distance)
            window.layoutIfNeeded()
            let inside = MacVimElement.collect(in: window).filter { $0.scrollView === scrollView }
            if !inside.isEmpty { elements = inside }
        }
        current = MacVimElement.first(of: elements, last: last).map { elements[$0] }
        reveal()
        return true
    }

    /// Scrolls the cursor's element clear of the bars that lie over its scroll view.
    private func reveal() {
        guard let current, let scrollView = current.scrollView, let window = scrollView.window else { return }
        let clip = scrollView.contentView
        let frame = clip.convert(window.convertFromScreen(current.currentFrame), from: nil)
        if MacVimElement.scrollsSideways(scrollView) { Self.scroll(scrollView, sidewaysTo: frame) }
        let insets = scrollView.contentInsets
        var visible = clip.bounds
        visible.origin.y += insets.top + 8
        visible.size.height -= insets.top + insets.bottom + 16
        guard visible.height > 0, frame.height < visible.height else { return }
        let above = visible.minY - frame.minY
        let below = frame.maxY - visible.maxY
        if above > 0 {
            _ = Self.scroll(scrollView, by: clip.isFlipped ? -above : above)
        } else if below > 0 {
            _ = Self.scroll(scrollView, by: clip.isFlipped ? below : -below)
        }
    }

    private func scroll(by pages: CGFloat, in window: NSWindow) -> Bool {
        let scrollView = current?.scrollView ?? MacVimElement.collect(in: window)
            .compactMap(\.scrollView)
            .max { $0.frame.width * $0.frame.height < $1.frame.width * $1.frame.height }
        guard let scrollView else { return false }
        guard Self.scroll(scrollView, by: scrollView.contentView.bounds.height * pages) else { return true }
        window.layoutIfNeeded()
        // The cursor goes along, onto what is shown where it was.
        if let current {
            let shown = MacVimElement.collect(in: window).filter { $0.scrollView === scrollView && $0.isShown }
            self.current = shown.min {
                $0.frame.center.distance(to: current.frame.center)
                    < $1.frame.center.distance(to: current.frame.center)
            } ?? current
        }
        return true
    }

}

// MARK: - Acting
extension MacVimScreen {

    /// Return presses the element; `o` opens it as a double click does.
    private func activate(in window: NSWindow, doubled: Bool) -> Bool {
        guard current != nil else { return false }
        refresh(in: window)
        guard let element = current else { return false }
        if let input = element.textInput {
            enter(input, window, nil)
            return true
        }
        let flags = NSApp.currentEvent?.modifierFlags.intersection([.command, .shift, .option]) ?? []
        // Pressed a turn later: a press can open a menu, which tracks until it closes.
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                if doubled {
                    Self.click(element, in: window, count: 2, flags: flags)
                } else if Self.takesClick.contains(element.role) || !element.press() {
                    Self.click(element, in: window, count: 1, flags: flags)
                }
            }
        }
        return true
    }

    private func type(_ place: MacVimInsertPlace, in window: NSWindow) -> Bool {
        guard current != nil else { return false }
        refresh(in: window)
        guard let element = current else { return false }
        if let input = element.textInput {
            enter(input, window, place)
            return true
        }
        guard element.role == "AXTextField" || element.role == "AXTextArea" else { return false }
        Self.click(element, in: window, count: 1, flags: [])
        return true
    }

    private func showMenu() -> Bool {
        guard let element = current, let window else { return false }
        DispatchQueue.main.async {
            MainActor.assumeIsolated {
                if !element.showMenu() { Self.click(element, in: window, count: 1, flags: [], isRight: true) }
            }
        }
        return true
    }
}
