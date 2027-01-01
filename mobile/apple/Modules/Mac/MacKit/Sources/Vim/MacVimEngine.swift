import Foundation

/// Vim over one text: it reads keys in normal, visual and insert mode and edits the buffer.
@MainActor
public final class MacVimEngine {

    // MARK: - Dependencies
    let buffer: any MacVimBuffer
    let memory: MacVimMemory

    // MARK: - State
    public internal(set) var mode: MacVimMode
    var keys: [MacVimKey] = []
    /// The line typed after `:`, `/` or `?`, with that sign.
    public internal(set) var commandLine: String?
    public internal(set) var message: MacVimMessage?
    /// The two ends of a visual selection.
    var anchor = 0
    var head = 0
    /// The selection the engine set last; another one was made with the pointer.
    var shownSelection = NSRange(location: 0, length: 0)
    var column: CGFloat?
    /// Whether `$` was the last move, after which `j` and `k` keep to the ends of lines.
    var sticksToEnd = false
    var marks: [Character: Int] = [:]
    var recording: Character?
    var recorded: [MacVimKey] = []
    var replayDepth = 0
    /// The command that began the typing under way, and where its text starts.
    var typing: (command: MacVimCommand, start: Int)?
    /// Set by `⌃O`: where the caret typed, and whether that was the end of its line.
    var returnsToTyping: (caret: Int, atEnd: Bool)?

    public var pending: String {
        commandLine ?? String(keys.compactMap(\.character))
    }

    public var recordingRegister: Character? { recording }

    /// The character under the block cursor.
    public var cursor: Int {
        mode.isVisual ? head : buffer.vimSelection.location
    }

    var text: MacVimText { MacVimText(string: buffer.vimString as NSString) }

    // MARK: - Init
    public init(buffer: any MacVimBuffer, memory: MacVimMemory = .shared, mode: MacVimMode = .normal) {
        self.buffer = buffer
        self.memory = memory
        self.mode = mode
        shownSelection = buffer.vimSelection
        if mode == .normal { place(buffer.vimSelection.location) }
    }

    // MARK: - Methods
    /// Follows a selection made with the pointer or by the app: a range is a visual selection.
    public func follow() {
        let selection = buffer.vimSelection
        guard selection != shownSelection, !mode.isTyping else { return }
        shownSelection = selection
        column = nil
        if selection.length > 0 {
            anchor = selection.location
            head = text.previous(selection.upperBound)
            mode = .visual
        } else if mode.isVisual {
            mode = .normal
        }
    }

    public func handle(_ key: MacVimKey) -> MacVimOutcome {
        follow()
        let wasRecording = recording != nil
        let outcome = route(key)
        if wasRecording, recording != nil, replayDepth == 0 { recorded.append(key) }
        return outcome
    }

    private func route(_ key: MacVimKey) -> MacVimOutcome {
        if commandLine != nil { return typeCommandLine(key) }
        if mode.isTyping { return type(key) }
        return command(key)
    }

}

// MARK: - Modes, commands and showing
extension MacVimEngine {

    // MARK: - Insert mode
    func type(_ key: MacVimKey) -> MacVimOutcome {
        let isEscape = key.code == .escape
            || key.isControl && (key.code == .character("[") || key.code == .character("c"))
        if isEscape {
            endTyping()
            return .handled
        }
        if key.isControl {
            let caret = buffer.vimSelection.location
            switch key.code {
            case .character("w"):
                let start = max(text.previousWordStart(caret, big: false), text.lineStart(caret))
                delete(start..<caret)
                return .handled
            case .character("u"):
                delete(text.lineStart(caret)..<caret)
                return .handled
            case .character("h"):
                if caret > 0 { delete(text.previous(caret)..<caret) }
                return .handled
            case .character("o"):
                endTyping()
                buffer.vimSelection = NSRange(location: caret, length: 0)
                shownSelection = buffer.vimSelection
                returnsToTyping = (caret, caret == text.lineEnd(caret))
                return .handled
            default: return .passThrough
            }
        }
        if mode == .replace, let character = key.character { return overwrite(character) }
        return .passThrough
    }

    func delete(_ range: Range<Int>) {
        guard !range.isEmpty, buffer.vimIsEditable else { return }
        buffer.vimReplace(NSRange(range), with: "")
        buffer.vimSelection = NSRange(location: range.lowerBound, length: 0)
    }

    func overwrite(_ character: Character) -> MacVimOutcome {
        let caret = buffer.vimSelection.location
        let end = text.isLineFeed(caret) ? caret : text.next(caret)
        buffer.vimReplace(NSRange(location: caret, length: end - caret), with: String(character))
        buffer.vimSelection = NSRange(location: caret + String(character).utf16.count, length: 0)
        return .handled
    }

    func startTyping(_ command: MacVimCommand, replacing: Bool = false) {
        mode = replacing ? .replace : .insert
        typing = (command, buffer.vimSelection.location)
        shownSelection = buffer.vimSelection
    }

    func endTyping() {
        let caret = buffer.vimSelection.location
        if let typing {
            let string = buffer.vimString as NSString
            let isAfter = caret >= typing.start && caret <= string.length
            let inserted = isAfter
                ? string.substring(with: NSRange(location: typing.start, length: caret - typing.start)) : ""
            memory.lastChange = (typing.command, inserted)
            if isAfter { repeatTyping(inserted, typing.command) }
        }
        typing = nil
        mode = .normal
        let end = buffer.vimSelection.location
        place(end > text.lineStart(end) ? text.previous(end) : end)
    }

    /// `3i-` types the text three times; `3o-` opens three lines with it.
    private func repeatTyping(_ inserted: String, _ command: MacVimCommand) {
        guard case .insert(let place) = command.action, command.times > 1 else { return }
        let length = (inserted as NSString).length
        for _ in 1..<command.times {
            let opensLine = place == .below || place == .above
            if opensLine { buffer.vimOpenLine(below: true, at: buffer.vimSelection.location) }
            let caret = buffer.vimSelection.location
            buffer.vimReplace(NSRange(location: caret, length: 0), with: inserted)
            buffer.vimSelection = NSRange(location: caret + length, length: 0)
        }
    }

    // MARK: - Normal and visual mode
    func command(_ key: MacVimKey) -> MacVimOutcome {
        message = nil
        if key.code == .escape || key.isControl && key.code == .character("[") {
            returnsToTyping = nil
            return escape()
        }
        // Tab and keys the mode has no use for go to the app.
        if key.code == .tab, keys.isEmpty { return .passThrough }
        keys.append(key)
        var parser = MacVimParser(keys: keys, isVisual: mode.isVisual, isRecording: recording != nil)
        switch parser.parse() {
        case .incomplete: return .handled
        case .invalid:
            let isForeign = keys.count == 1 && key.isControl
            keys = []
            returnsToTyping = nil
            return isForeign ? .passThrough : .handled
        case .command(let command):
            keys = []
            // One command and no more, whatever it turns out to be.
            let isOneShot = returnsToTyping
            returnsToTyping = nil
            if let isOneShot {
                // The command runs from where the caret typed, past the last character as well.
                place(isOneShot.caret)
            }
            let before = shownSelection.location
            let outcome = run(command)
            if let isOneShot, mode == .normal {
                mode = .insert
                let end = text.lineEnd(shownSelection.location)
                if staysAtEnd(isOneShot, after: command, from: before, lineEnd: end) {
                    show(NSRange(location: end, length: 0))
                }
            }
            return outcome
        }
    }

    /// Whether the caret goes back past the last character of its line after the one command of `⌃O`.
    private func staysAtEnd(
        _ typed: (caret: Int, atEnd: Bool), after command: MacVimCommand, from before: Int, lineEnd: Int
    ) -> Bool {
        // A move goes where it says; only one to the end of the line, or one that could not move, ends past it.
        if case .move(let motion) = command.action {
            return motion == .lineEnd || typed.atEnd && shownSelection.location == before
        }
        return typed.atEnd || typed.caret >= lineEnd
    }

    func escape() -> MacVimOutcome {
        if !keys.isEmpty {
            keys = []
            return .handled
        }
        if mode.isVisual {
            endVisual(at: head)
            return .handled
        }
        return .leave(nil)
    }

    func run(_ command: MacVimCommand) -> MacVimOutcome {
        switch command.action {
        case .move(let motion): return move(motion, command)
        case .activate:
            if !buffer.vimActivate() { return move(.lineDown, command) }
            place(buffer.vimSelection.location)
        case .operate, .insert, .replaceMode, .deleteCharacters, .substitute, .replaceCharacter, .toggleCase, .join,
             .paste, .add:
            edit(command)
        case .undo, .redo, .repeatChange, .visual, .reselect, .swapEnds, .selectObject, .startMacro, .stopMacro,
             .playMacro, .setMark, .commandLine, .scrollHalf, .scrollPage, .center, .top, .bottom:
            act(command)
        }
        return .handled
    }

    /// The commands that change the text.
    private func edit(_ command: MacVimCommand) {
        switch command.action {
        case .operate(let operation, let target): operate(operation, target, command)
        case .insert(let place): insert(place, command)
        case .replaceMode: if buffer.vimIsEditable { startTyping(command, replacing: true) }
        case .deleteCharacters(let backward): deleteCharacters(backward: backward, command)
        case .substitute: substitute(command)
        case .replaceCharacter(let character): replaceCharacter(character, command)
        case .toggleCase: toggleCase(command)
        case .join(let spaced): join(spaced: spaced, command)
        case .paste(let below): paste(below: below, command)
        case .add(let sign): add(sign * command.times)
        case .move, .activate, .undo, .redo, .repeatChange, .visual, .reselect, .swapEnds, .selectObject, .startMacro,
             .stopMacro, .playMacro, .setMark, .commandLine, .scrollHalf, .scrollPage, .center, .top, .bottom:
            break
        }
    }

    /// The commands that change neither the text nor, by themselves, where the cursor is.
    private func act(_ command: MacVimCommand) {
        switch command.action {
        case .undo: history(command.times, buffer.vimUndo)
        case .redo: history(command.times, buffer.vimRedo)
        case .repeatChange: repeatChange(command.count)
        case .visual(let linewise): visual(linewise: linewise)
        case .reselect: reselect()
        case .swapEnds:
            swap(&anchor, &head)
            showVisual()
        case .selectObject(let object, let around): selectObject(object, around: around)
        case .startMacro, .stopMacro, .playMacro: macro(command)
        case .setMark(let name): marks[name] = cursor
        case .commandLine(let sign): commandLine = String(sign)
        case .scrollHalf(let down): scroll(lines: down ? 12 : -12)
        case .scrollPage(let down): scroll(lines: down ? 24 : -24)
        case .center, .top, .bottom: show(shownSelection)
        case .move, .activate, .operate, .insert, .replaceMode, .deleteCharacters, .substitute, .replaceCharacter,
             .toggleCase, .join, .paste, .add:
            break
        }
    }

    private func macro(_ command: MacVimCommand) {
        switch command.action {
        case .startMacro(let register):
            recording = register
            recorded = []
        case .stopMacro: stopMacro()
        case .playMacro(let register): play(register, times: command.times)
        case .move, .activate, .operate, .insert, .replaceMode, .deleteCharacters, .substitute, .replaceCharacter,
             .toggleCase, .join, .paste, .add, .undo, .redo, .repeatChange, .visual, .reselect, .swapEnds,
             .selectObject, .setMark, .commandLine, .scrollHalf, .scrollPage, .center, .top, .bottom:
            break
        }
    }

    // MARK: - Showing
    func show(_ range: NSRange) {
        buffer.vimSelection = range
        shownSelection = buffer.vimSelection
    }

    func place(_ index: Int) {
        show(NSRange(location: text.clamped(index), length: 0))
    }

    /// Ends what is under way, as when the text loses the keyboard.
    public func reset(to newMode: MacVimMode = .normal) {
        keys = []
        commandLine = nil
        typing = nil
        returnsToTyping = nil
        column = nil
        mode = newMode
        shownSelection = buffer.vimSelection
        if newMode == .normal { place(buffer.vimSelection.location) }
    }
}
