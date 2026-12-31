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
    private let screen = MacVimScreen()
    private let memory = MacVimMemory.shared
    private let defaults: UserDefaults

    // MARK: - State
    private var session: Session?
    /// Where the caret goes in the text the cursor is about to enter.
    private var entry: (view: NSView, place: MacVimInsertPlace)?
    private var overlay: MacVimOverlayView?
    private var timer: Timer?
    private var observation: NSObjectProtocol?
    private var isOn = false

    /// One text under the keyboard.
    private struct Session {

        weak var view: NSTextView?
        let engine: MacVimEngine
        let caretColor: NSColor
    }

    public var mode: MacVimMode? { session?.engine.mode }

    // MARK: - Init
    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        memory.setClipboard = Self.write
        memory.clipboard = { [weak memory] in Self.read(remembering: memory) }
        screen.enter = { [weak self] view, window, place in self?.enter(view, in: window, at: place) }
        screen.enterDocument = { [weak self] view, window, fromBelow in
            self?.move(into: view, in: window, fromBelow: fromBelow)
        }
    }

    // MARK: - Life
    /// Follows the setting for as long as the app runs.
    public func start() {
        observation = NotificationCenter.default.addObserver(
            forName: UserDefaults.didChangeNotification, object: nil, queue: .main
        ) { [weak self] _ in MainActor.assumeIsolated { self?.settingChanged() } }
        settingChanged()
    }

    private func settingChanged() {
        let isOn = defaults.bool(forKey: MacVimSettings.key)
        guard isOn != self.isOn else { return }
        self.isOn = isOn
        // SwiftUI builds its accessibility tree, which the cursor moves over, only when somebody asks for it.
        NSApp.accessibilitySetValue(
            isOn, forAttribute: NSAccessibility.Attribute(rawValue: "AXEnhancedUserInterface")
        )
        timer?.invalidate()
        timer = nil
        if isOn {
            timer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: true) { [weak self] _ in
                MainActor.assumeIsolated { self?.draw() }
            }
        } else {
            endSession()
            screen.forget()
            overlay?.removeFromSuperview()
            overlay = nil
        }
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
        if let text { return handle(key, in: text, window) }
        endSession()
        return screen.handle(key, in: window)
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
        screen.forget()
        let session = session(for: view)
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
        // A field of one line has no lines to move over, and Return there is the field's.
        if !engine.mode.isTyping, view.isFieldEditor, key.code == .return { return false }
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
        endSession()
        window.makeFirstResponder(nil)
        screen.select(around: direction == nil ? caret : frame, in: window, moving: direction)
        return true
    }

    private static func isModal(_ window: NSWindow) -> Bool {
        MacVimElement.hasModalPanel(in: window)
    }

}

// MARK: - Texts and drawing
extension MacVimController {

    // MARK: - Texts
    private func session(for view: NSTextView) -> Session {
        if let session, session.view === view { return session }
        endSession()
        let buffer: any MacVimBuffer = (view as? MacVimTextHost)?.makeVimBuffer() ?? MacVimTextViewBuffer(view)
        // A document is read with the cursor in normal mode; a field is focused to be typed into.
        let isDocument = view is MacVimTextHost || !view.isEditable
        let engine = MacVimEngine(buffer: buffer, memory: memory, mode: isDocument ? .normal : .insert)
        let session = Session(view: view, engine: engine, caretColor: view.insertionPointColor)
        self.session = session
        return session
    }

    private func endSession() {
        guard let session else { return }
        session.view?.insertionPointColor = session.caretColor
        self.session = nil
    }

    /// Gives the keyboard to a text the screen cursor stands on.
    private func enter(_ input: NSView, in window: NSWindow, at place: MacVimInsertPlace?) {
        if let guarded = input as? any MacVimGuardedText { guarded.vimTakeFocus() } else {
            window.makeFirstResponder(input)
        }
        guard let view = window.firstResponder as? NSTextView else { return }
        let session = session(for: view)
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
        let session = session(for: view)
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
        var content = MacVimOverlayView.Content()
        if let view = window.firstResponder as? NSTextView {
            screen.forget()
            content = self.content(of: session(for: view), view, window)
        } else {
            endSession()
            content.ring = screen.ring(in: window)
            content.badge = String(localized: "vim.mode.normal", bundle: .module)
            content.detail = screen.pending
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
        content.detail = engine.commandLine ?? (engine.pending.isEmpty ? engine.message ?? "" : engine.pending)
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

    // MARK: - Clipboard
    private static let linewiseType = NSPasteboard.PasteboardType("cz.alldots.vim-linewise")

    private static func write(_ register: MacVimRegister) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(register.text, forType: .string)
        for (type, data) in register.forms where type != NSPasteboard.PasteboardType.string.rawValue {
            pasteboard.setData(data, forType: NSPasteboard.PasteboardType(type))
        }
        if register.isLinewise { pasteboard.setData(Data([1]), forType: linewiseType) }
    }

    private static func read(remembering memory: MacVimMemory?) -> MacVimRegister? {
        let pasteboard = NSPasteboard.general
        guard let string = pasteboard.string(forType: .string) else { return memory?.registers["\""] }
        var forms: [String: Data] = [:]
        for type in pasteboard.types ?? [] {
            forms[type.rawValue] = pasteboard.data(forType: type)
        }
        let isLinewise = pasteboard.data(forType: linewiseType) != nil || string.hasSuffix("\n")
        return MacVimRegister(text: string, isLinewise: isLinewise, forms: forms)
    }
}
