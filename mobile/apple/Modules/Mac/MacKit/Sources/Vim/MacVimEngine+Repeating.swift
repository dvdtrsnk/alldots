import Foundation

extension MacVimEngine {

    // MARK: - Repeating
    func repeatChange(_ count: Int?) {
        guard let change = memory.lastChange else { return }
        var command = change.command
        if let count { command.count = count }
        _ = run(command)
        guard mode.isTyping else { return }
        let caret = buffer.vimSelection.location
        let length = mode == .replace
            ? min((change.inserted as NSString).length, text.lineEnd(caret) - caret) : 0
        buffer.vimReplace(NSRange(location: caret, length: length), with: change.inserted)
        buffer.vimSelection = NSRange(location: caret + (change.inserted as NSString).length, length: 0)
        endTyping()
    }

    func stopMacro() {
        guard let recording else { return }
        memory.macros[recording] = recorded
        self.recording = nil
    }

    func play(_ register: Character, times: Int) {
        let name = register == "@" ? memory.lastMacro : register
        guard let name, let macro = memory.macros[name], replayDepth < 10 else { return }
        memory.lastMacro = name
        replayDepth += 1
        defer { replayDepth -= 1 }
        for _ in 0..<min(times, 1000) {
            for key in macro {
                switch handle(key) {
                case .handled: break
                case .passThrough: if mode.isTyping { buffer.vimType(key) }
                case .leave: return
                }
            }
        }
    }

    // MARK: - Visual mode
    var visualRange: NSRange {
        let low = min(anchor, head)
        let high = text.next(max(anchor, head))
        return NSRange(location: low, length: high - low)
    }

    func visual(linewise: Bool) {
        let target: MacVimMode = linewise ? .visualLine : .visual
        if mode == target { return endVisual(at: head) }
        if !mode.isVisual {
            anchor = buffer.vimSelection.location
            head = anchor
        }
        mode = target
        showVisual()
    }

    func showVisual() {
        let range = mode == .visualLine ? text.lines(from: anchor, to: head) : visualRange
        show(range)
    }

    func endVisual(at index: Int) {
        if mode.isVisual { memory.lastVisual = (anchor, head, mode == .visualLine) }
        mode = .normal
        place(index)
    }

    func reselect() {
        guard let last = memory.lastVisual else { return }
        anchor = min(last.anchor, text.length)
        head = min(last.head, text.length)
        mode = last.linewise ? .visualLine : .visual
        showVisual()
    }

    func selectObject(_ object: Character, around: Bool) {
        guard let range = text.textObject(object, around: around, at: head), range.length > 0 else { return }
        anchor = range.location
        head = text.previous(range.upperBound)
        if object == "p" { mode = .visualLine }
        showVisual()
    }
}
