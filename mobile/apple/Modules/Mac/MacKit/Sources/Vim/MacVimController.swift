import AppKit

/// Whether the Vim mode is on, a choice of this Mac.
public enum MacVimSettings {

    public static let key = "macVimMode"
}

/// The Vim mode of the whole app. The app hands it every key before anything else reads it: over a text it is Vim's
/// editing, everywhere else a cursor over the elements of the window.
@MainActor
public final class MacVimController {

    public static let shared = MacVimController()

    // MARK: - Dependencies
    private let memory = MacVimMemory.shared
    private let defaults: UserDefaults

    // MARK: - State
    private var windows: [ObjectIdentifier: WindowState] = [:]
    private var overlay: MacVimOverlayView?
    private var timer: Timer?
    private var observations: [NSObjectProtocol] = []
    private var isOn = false
    /// Takes back the request for the texts of SwiftUI; nil while the mode is off.
    private var stopListening: (() -> Void)?

    /// What the mode keeps for one window: its cursor over the elements and the text under its keyboard.
    private final class WindowState {

        let screen = MacVimScreen()
        var session: Session?
    }

    /// One text under the keyboard.
    private struct Session {

        weak var view: NSTextView?
        /// The field the shared field editor of a window works for.
        weak var field: AnyObject?
        let engine: MacVimEngine
        let caretColor: NSColor
    }

    // MARK: - Init
    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        memory.setClipboard = MacVimClipboard.write
        memory.clipboard = { [weak memory] in MacVimClipboard.read(remembering: memory) }
    }

    // MARK: - Life
    /// Follows the setting for as long as the app runs.
    public func start() {
        let center = NotificationCenter.default
        observations = [
            center.addObserver(
                forName: UserDefaults.didChangeNotification, object: nil, queue: .main
            ) { [weak self] _ in
                MainActor.assumeIsolated { self?.settingChanged() }
            },
            // The cursor holds an element of the page, which must not outlive its window.
            center.addObserver(forName: NSWindow.willCloseNotification, object: nil, queue: .main) { [weak self] note in
                guard let window = note.object as? NSWindow else { return }
                let id = ObjectIdentifier(window)
                MainActor.assumeIsolated { self?.close(id) }
            }
        ]
        settingChanged()
    }

    private func settingChanged() {
        let isOn = defaults.bool(forKey: MacVimSettings.key)
        guard isOn != self.isOn else { return }
        self.isOn = isOn
        // The cursor moves over the accessibility tree of SwiftUI.
        if isOn {
            stopListening = MacAccessibilityDemand.shared.use()
        } else {
            stopListening?()
            stopListening = nil
        }
        timer?.invalidate()
        timer = nil
        if isOn {
            timer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.draw() }
            }
        } else {
            for id in Array(windows.keys) { close(id) }
            overlay?.removeFromSuperview()
            overlay = nil
        }
    }

    private func state(of window: NSWindow) -> WindowState {
        let id = ObjectIdentifier(window)
        if let state = windows[id] { return state }
        let state = WindowState()
        state.screen.enter = { [weak self] view, window, place in self?.enter(view, in: window, at: place) }
        state.screen.enterDocument = { [weak self] view, window, fromBelow in
            self?.move(into: view, in: window, fromBelow: fromBelow)
        }
        windows[id] = state
        return state
    }

    private func close(_ id: ObjectIdentifier) {
        guard let state = windows.removeValue(forKey: id) else { return }
        endSession(of: state)
    }

    /// A password is AppKit's alone: nothing of it may reach a register, the clipboard or a repeat.
    private static func isSecret(_ view: NSTextView) -> Bool {
        view.isFieldEditor && view.delegate is NSSecureTextField
    }

    // MARK: - Keys
    /// Takes the key of `event`; `false` lets the app have it.
    public func handle(_ event: NSEvent) -> Bool {
        guard isOn, event.type == .keyDown, let eventWindow = event.window ?? NSApp.keyWindow else { return false }
        let window = Self.target(of: eventWindow)
        let text = window.firstResponder as? NSTextView
        if text?.hasMarkedText() == true { return false }
        guard let key = MacVimKey(event: event) else { return false }
        defer { DispatchQueue.main.async { [weak self] in MainActor.assumeIsolated { self?.draw() } } }
        if let text {
            guard !Self.isSecret(text) else {
                endSession(of: state(of: window))
                // Escape still puts the cursor back on the elements around the field.
                return key.code == .escape && leave(text, window, nil)
            }
            return handle(key, in: text, window)
        }
        let state = state(of: window)
        endSession(of: state)
        return state.screen.handle(key, in: window)
    }

    static func post(_ keyCode: UInt16, _ flags: NSEvent.ModifierFlags, to window: NSWindow) {
        let characters: [UInt16: String] = [
            48: "\t", 125: "\u{F701}", 126: "\u{F700}", 33: "[", 30: "]"
        ]
        for type in [NSEvent.EventType.keyDown, .keyUp] {
            guard let event = NSEvent.keyEvent(
                with: type, location: .zero, modifierFlags: flags, timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: characters[keyCode] ?? "",
                charactersIgnoringModifiers: characters[keyCode] ?? "", isARepeat: false, keyCode: keyCode
            ) else { continue }
            NSApp.postEvent(event, atStart: false)
        }
    }

    /// A popover takes the keys of the window under it, also without a focused control of its own.
    private static func target(of window: NSWindow) -> NSWindow {
        window.childWindows?.first { $0.isVisible && String(describing: type(of: $0)).contains("Popover") } ?? window
    }

    private func handle(_ key: MacVimKey, in view: NSTextView, _ window: NSWindow) -> Bool {
        state(of: window).screen.forget()
        let session = session(for: view, in: window)
        let engine = session.engine
        if let host = view as? MacVimTextHost, !engine.mode.isTyping {
            if host.vimHasBlockSelection { return handleBlocks(key, in: view, window) }
            // A menu opened with the pointer is typed into.
            if host.vimEscapeBelongsToView { engine.reset(to: .insert) }
        }
        if engine.mode.isTyping, key.code == .escape, (view as? MacVimTextHost)?.vimEscapeBelongsToView == true {
            return false
        }
        // In a field of one line `⌃J` and `⌃K` move through what is offered under it.
        if engine.mode.isTyping, key.isControl, view.isFieldEditor, let arrow = Self.arrow(for: key) {
            // As the arrow itself, so that whatever listens to the arrows under the field hears it.
            Self.post(arrow, [], to: window)
            return true
        }
        // A field of one line has no lines to move over, and Return there is the field's, unless it ends a search or a
        // command being written.
        if !engine.mode.isTyping, engine.commandLine == nil, view.isFieldEditor, key.code == .return { return false }
        switch engine.handle(key) {
        case .handled: return true
        case .passThrough: return false
        case .leave(let direction): return leave(view, window, direction)
        }
    }

    private static func arrow(for key: MacVimKey) -> UInt16? {
        switch key.code {
        case .character("j"): 125
        case .character("k"): 126
        default: nil
        }
    }

    /// Whole blocks are selected: `h j k l` are the arrows there.
    private func handleBlocks(_ key: MacVimKey, in view: NSTextView, _ window: NSWindow) -> Bool {
        let arrows: [Character: UInt16] = ["h": 123, "j": 125, "k": 126, "l": 124]
        guard let code = key.character.flatMap({ arrows[$0] }),
              let event = NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, characters: "", charactersIgnoringModifiers: "",
                isARepeat: false, keyCode: code
              ) else { return false }
        view.keyDown(with: event)
        return true
    }

    /// The cursor goes from a text onto the elements around it.
    private func leave(_ view: NSTextView, _ window: NSWindow, _ direction: MacVimDirection?) -> Bool {
        // In a panel Escape closes it, which is the field's to do.
        if direction == nil, view.isFieldEditor, window.isSheet || Self.isModal(window) { return false }
        let visible = view.isFieldEditor ? (view.delegate as? NSView) ?? view : view
        let frame = window.convertToScreen(visible.convert(visible.bounds, to: nil))
        let caret = direction == nil ? window.convertToScreen(view.convert(
            MacVimTextViewBuffer.rect(of: view.selectedRange().location, in: view) ?? view.bounds, to: nil
        )) : frame
        let state = state(of: window)
        endSession(of: state)
        window.makeFirstResponder(nil)
        state.screen.select(around: direction == nil ? caret : frame, in: window, moving: direction)
        return true
    }

    private static func isModal(_ window: NSWindow) -> Bool {
        MacVimElement.hasModalPanel(in: window)
    }

}

// MARK: - Texts and drawing
extension MacVimController {

    // MARK: - Texts
    private func session(for view: NSTextView, in window: NSWindow) -> Session {
        let state = state(of: window)
        let field = view.isFieldEditor ? view.delegate as AnyObject? : nil
        if let session = state.session, session.view === view, session.field === field { return session }
        endSession(of: state)
        let buffer: any MacVimBuffer = (view as? MacVimTextHost)?.makeVimBuffer() ?? MacVimTextViewBuffer(view)
        // A document is read with the cursor in normal mode; a field is focused to be typed into.
        let isDocument = view is MacVimTextHost || !view.isEditable
        let engine = MacVimEngine(buffer: buffer, memory: memory, mode: isDocument ? .normal : .insert)
        let session = Session(
            view: view, field: field, engine: engine, caretColor: view.insertionPointColor
        )
        state.session = session
        return session
    }

    private func endSession(of state: WindowState) {
        guard let session = state.session else { return }
        session.view?.insertionPointColor = session.caretColor
        state.session = nil
    }

    /// Gives the keyboard to a text the screen cursor stands on.
    private func enter(_ input: NSView, in window: NSWindow, at place: MacVimInsertPlace?) {
        if let guarded = input as? any MacVimGuardedText { guarded.vimTakeFocus() } else {
            window.makeFirstResponder(input)
        }
        guard let view = window.firstResponder as? NSTextView, !Self.isSecret(view) else { return }
        let session = session(for: view, in: window)
        // A field is entered to be typed into: behind its text in a line, where its caret was in a box of its own.
        guard view is MacVimTextHost else {
            if view.isFieldEditor {
                view.setSelectedRange(NSRange(location: (view.string as NSString).length, length: 0))
            }
            session.engine.reset(to: .insert)
            return
        }
        // A document is entered in normal mode; `i`, `a`, `I` and `A` start to type at once.
        view.setSelectedRange(NSRange(location: 0, length: 0))
        session.engine.reset(to: .normal)
        switch place {
        case .here: _ = session.engine.handle(MacVimKey("i"))
        case .lineEnd: _ = session.engine.handle(MacVimKey("A"))
        case .lineFirstNonBlank: _ = session.engine.handle(MacVimKey("I"))
        case nil, .after, .lineStart, .below, .above: break
        }
    }

    /// The note entered from above or below, at its first or its last line.
    func move(into view: NSTextView, in window: NSWindow, fromBelow: Bool) {
        window.makeFirstResponder(view)
        let session = session(for: view, in: window)
        let length = (view.string as NSString).length
        view.setSelectedRange(NSRange(location: fromBelow ? max(length - 1, 0) : 0, length: 0))
        session.engine.reset(to: .normal)
        view.scrollRangeToVisible(view.selectedRange())
    }

    // MARK: - Drawing
    private func draw() {
        guard isOn else { return }
        guard let key = NSApp.keyWindow, NSApp.isActive else {
            overlay?.content = .init()
            return
        }
        let window = Self.target(of: key)
        let state = state(of: window)
        var content = MacVimOverlayView.Content()
        if let view = window.firstResponder as? NSTextView {
            state.screen.forget()
            if Self.isSecret(view) {
                endSession(of: state)
            } else {
                content = self.content(of: session(for: view, in: window), view, window)
            }
        } else {
            endSession(of: state)
            content.ring = state.screen.ring(in: window)
            content.badge = String(localized: "vim.mode.normal", bundle: .module)
            content.detail = state.screen.pending
        }
        show(content, in: window)
    }

    private func content(of session: Session, _ view: NSTextView, _ window: NSWindow) -> MacVimOverlayView.Content {
        let engine = session.engine
        if !engine.mode.isTyping { engine.follow() }
        var content = MacVimOverlayView.Content()
        let isTyping = engine.mode.isTyping
        view.insertionPointColor = isTyping ? session.caretColor : .clear
        content.badge = Self.title(of: engine.mode)
        if let register = engine.recordingRegister { content.badge += " ● @\(register)" }
        let message = engine.message.map(Self.text(of:)) ?? ""
        content.detail = engine.commandLine ?? (engine.pending.isEmpty ? message : engine.pending)
        let blocks = (view as? MacVimTextHost)?.vimHasBlockSelection == true
        if !isTyping, !blocks { content.cursor = Self.cursorRect(at: engine.cursor, in: view) }
        return content
    }

    private static func cursorRect(at index: Int, in view: NSTextView) -> NSRect? {
        guard let window = view.window else { return nil }
        let string = view.string as NSString
        var rect: NSRect
        if index < string.length, string.character(at: index) != 10 {
            let range = string.rangeOfComposedCharacterSequence(at: index)
            rect = window.convertFromScreen(view.firstRect(forCharacterRange: range, actualRange: nil))
        } else {
            let range = NSRange(location: min(index, string.length), length: 0)
            rect = window.convertFromScreen(view.firstRect(forCharacterRange: range, actualRange: nil))
            rect.size.width = 8
        }
        guard rect.height > 0 else { return nil }
        rect.size.width = max(rect.width, 8)
        // Not over the bars the page scrolls under.
        let shown = view.convert(view.visibleRect, to: nil)
        return shown.insetBy(dx: -8, dy: 0).contains(rect.center) ? rect : nil
    }

    private static func title(of mode: MacVimMode) -> String {
        switch mode {
        case .normal: String(localized: "vim.mode.normal", bundle: .module)
        case .insert: String(localized: "vim.mode.insert", bundle: .module)
        case .replace: String(localized: "vim.mode.replace", bundle: .module)
        case .visual: String(localized: "vim.mode.visual", bundle: .module)
        case .visualLine: String(localized: "vim.mode.visualLine", bundle: .module)
        }
    }

    private static func text(of message: MacVimMessage) -> String {
        switch message {
        case .markNotSet: String(localized: "vim.message.markNotSet", bundle: .module)
        case .patternNotFound(let pattern):
            String(format: String(localized: "vim.message.patternNotFound", bundle: .module), locale: .current, pattern)
        case .notACommand(let line):
            String(format: String(localized: "vim.message.notACommand", bundle: .module), locale: .current, line)
        case .substitutions(let count):
            String(format: String(localized: "vim.message.substitutions", bundle: .module), locale: .current, count)
        }
    }

    private func show(_ content: MacVimOverlayView.Content, in window: NSWindow) {
        guard let host = window.contentView?.superview else { return }
        let overlay = overlay ?? MacVimOverlayView(frame: host.bounds)
        self.overlay = overlay
        if overlay.superview !== host {
            overlay.removeFromSuperview()
            overlay.frame = host.bounds
            overlay.autoresizingMask = [.width, .height]
            host.addSubview(overlay, positioned: .above, relativeTo: nil)
            overlay.content = .init()
        }
        overlay.content = content
    }
}
