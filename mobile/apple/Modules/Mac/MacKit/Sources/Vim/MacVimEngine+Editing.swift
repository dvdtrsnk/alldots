import Foundation

extension MacVimEngine {

    // MARK: - Operators
    func operate(_ operation: MacVimOperator, _ target: MacVimTarget, _ command: MacVimCommand) {
        guard operation == .yank || buffer.vimIsEditable else { return }
        var range: NSRange
        var linewise = false
        var command = command
        /// A position on the last line the range covers.
        let last: Int
        if mode.isVisual {
            last = max(anchor, head)
            linewise = mode == .visualLine || target == .motion(.currentLine)
            range = linewise ? text.lines(from: anchor, to: head) : visualRange
            memory.lastVisual = (anchor, head, mode == .visualLine)
            mode = .normal
            // `.` works on as much again from the cursor, not on the line.
            let size = linewise
                ? text.number(ofLineAt: max(anchor, head)) - text.number(ofLineAt: min(anchor, head)) + 1
                : (buffer.vimString as NSString).substring(with: range).count
            command.action = .operate(operation, .extent(size, linewise: linewise))
        } else {
            guard let found = self.range(of: operation, target, command) else { return }
            (range, linewise, last) = found
        }
        let covering = linewise ? lines(range, through: last) : range
        apply(operation, to: range, linewise: linewise, covering: covering, command)
    }

    func range(
        of operation: MacVimOperator, _ target: MacVimTarget, _ command: MacVimCommand
    ) -> (NSRange, Bool, Int)? {
        let from = cursor
        let text = text
        switch target {
        case .extent(let size, let linewise):
            if linewise {
                let last = text.line(from, offsetBy: size - 1)
                return (text.lines(from: from, to: last), true, last)
            }
            let end = repeated(size, from) { text.next($0) }
            return (NSRange(location: from, length: end - from), false, end)
        case .lines:
            let last = text.line(from, offsetBy: command.times - 1)
            return (text.lines(from: from, to: last), true, last)
        case .object(let object, let around):
            guard let range = text.textObject(object, around: around, at: from) else { return nil }
            return (range, object == "p", max(range.upperBound - 1, range.location))
        case .motion(var motion):
            // `cw` changes up to the end of the word and leaves the space behind it.
            if operation == .change, case .wordNext(let big) = motion, from < text.length,
               !text.character(from).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let word = text.textObject(big ? "W" : "w", around: false, at: from)
                if command.times == 1, let word {
                    return (NSRange(location: from, length: word.upperBound - from), false, from)
                }
                motion = .wordEnd(big: big)
            }
            guard let move = self.target(of: motion, from: from, count: command.count) else { return nil }
            if move.kind == .linewise {
                return (text.lines(from: from, to: move.index), true, max(from, move.index))
            }
            var low = min(from, move.index)
            var high = max(from, move.index)
            if move.kind == .inclusive { high = text.next(high) }
            if case .lineEnd = motion { high = text.lineEnd(text.line(from, offsetBy: command.times - 1)) }
            // `dw` on the last word of a line leaves the line feed.
            if case .wordNext = motion, high > text.lineEnd(low), text.lineEnd(low) > low {
                high = text.lineEnd(low)
            }
            low = min(low, high)
            return (NSRange(location: low, length: high - low), false, high)
        }
    }

    /// The range of whole lines as the buffer is told it. An empty last line has no character of its own, so a range
    /// that covers it reaches one past the text; without that it would be the same as the range of the lines above.
    func lines(_ range: NSRange, through last: Int) -> NSRange {
        let text = text
        let isEmptyLast = last >= text.length && text.length > 0 && text.isLineFeed(text.length - 1)
        return isEmptyLast ? NSRange(location: range.location, length: range.length + 1) : range
    }

    func apply(
        _ operation: MacVimOperator, to range: NSRange, linewise: Bool, covering: NSRange, _ command: MacVimCommand
    ) {
        switch operation {
        case .delete:
            guard range.length > 0 || linewise else { return }
            store(buffer.vimRegister(of: covering, linewise: linewise), command.register, isDelete: true)
            buffer.vimDelete(covering, linewise: linewise)
            place(linewise ? text.firstNonBlank(min(range.location, text.length)) : range.location)
            memory.lastChange = (command, "")
        case .change:
            var range = range
            if range.length > 0 {
                store(buffer.vimRegister(of: covering, linewise: linewise), command.register, isDelete: true)
                // Changing whole lines keeps one, with its format, to write into: a covered empty last line, if any.
                if linewise, covering == range, !buffer.vimString.isEmpty, text.isLineFeed(range.upperBound - 1) {
                    range.length -= 1
                }
                buffer.vimReplace(range, with: "")
            }
            mode = .normal
            buffer.vimSelection = NSRange(location: range.location, length: 0)
            startTyping(command)
        case .yank:
            store(buffer.vimRegister(of: covering, linewise: linewise), command.register, isDelete: false)
            placeAfterYank(range, linewise: linewise)
        case .indent, .outdent:
            let delta = operation == .indent ? 1 : -1
            // A count widens the range of a normal command; after a selection it is the number of levels.
            var levels = 1
            if case .operate(_, .extent) = command.action { levels = command.times }
            for _ in 0..<levels {
                buffer.vimIndent(covering, by: delta)
            }
            place(text.firstNonBlank(min(range.location, text.length)))
            memory.lastChange = (command, "")
        case .lowercase, .uppercase, .swapCase:
            transform(range) { string in
                switch operation {
                case .lowercase: string.lowercased()
                case .uppercase: string.uppercased()
                default: Self.swappedCase(string)
                }
            }
            place(range.location)
            memory.lastChange = (command, "")
        }
    }

    /// The cursor stays, or goes up to the first of the yanked lines in its column.
    private func placeAfterYank(_ range: NSRange, linewise: Bool) {
        let caret = buffer.vimSelection.location
        guard linewise else { return place(range.location) }
        guard caret > text.lineEnd(range.location) else { return place(max(caret, range.location)) }
        let column = caret - text.lineStart(caret)
        place(min(range.location + column, text.lineEnd(range.location)))
    }

    static func swappedCase(_ string: String) -> String {
        string.map { $0.isUppercase ? $0.lowercased() : $0.uppercased() }.joined()
    }

    /// Changes the characters of `range` one by one from its end, so that each keeps its own format and lines stay.
    func transform(_ range: NSRange, _ change: (String) -> String) {
        var position = range.upperBound
        while position > range.location {
            let start = text.previous(position)
            let old = text.character(start)
            let new = change(old)
            if new != old { buffer.vimReplace(NSRange(location: start, length: position - start), with: new) }
            position = start
        }
    }

    // MARK: - Registers
    func store(_ register: MacVimRegister, _ name: Character?, isDelete: Bool) {
        if name == "_" { return }
        if let name, name.isLetter, name.isUppercase {
            let lower = Character(name.lowercased())
            let old = memory.registers[lower]
            memory.registers[lower] = MacVimRegister(
                text: (old?.text ?? "") + register.text, isLinewise: register.isLinewise || old?.isLinewise == true
            )
            return
        }
        if let name, name != "\"", name != "+", name != "*" {
            memory.registers[name] = register
            return
        }
        memory.registers["\""] = register
        if !isDelete { memory.registers["0"] = register }
        memory.setClipboard?(register)
    }

    func register(_ name: Character?) -> MacVimRegister? {
        if let name, name != "\"", name != "+", name != "*" {
            return memory.registers[Character(name.lowercased())]
        }
        return memory.clipboard.map { $0() } ?? memory.registers["\""]
    }

    // MARK: - Editing
    func insert(_ place: MacVimInsertPlace, _ command: MacVimCommand) {
        guard buffer.vimIsEditable else { return }
        let text = text
        let from = cursor
        switch place {
        case .here: break
        case .after:
            if from < text.lineEnd(from) { buffer.vimSelection = NSRange(location: text.next(from), length: 0) }
        case .lineFirstNonBlank: buffer.vimSelection = NSRange(location: text.firstNonBlank(from), length: 0)
        case .lineStart: buffer.vimSelection = NSRange(location: text.lineStart(from), length: 0)
        case .lineEnd: buffer.vimSelection = NSRange(location: text.lineEnd(from), length: 0)
        case .below: buffer.vimOpenLine(below: true, at: from)
        case .above: buffer.vimOpenLine(below: false, at: from)
        }
        startTyping(command)
    }

    func deleteCharacters(backward: Bool, _ command: MacVimCommand) {
        if mode.isVisual { return operate(.delete, .lines, command) }
        guard buffer.vimIsEditable else { return }
        let from = cursor
        guard let move = target(of: backward ? .left : .right, from: from, count: command.count),
              move.index != from else { return }
        let range = NSRange(location: min(from, move.index), length: abs(move.index - from))
        store(buffer.vimRegister(of: range, linewise: false), command.register, isDelete: true)
        buffer.vimReplace(range, with: "")
        place(range.location)
        memory.lastChange = (command, "")
    }

    func substitute(_ command: MacVimCommand) {
        guard buffer.vimIsEditable else { return }
        let from = cursor
        let end = target(of: .right, from: from, count: command.count)?.index ?? from
        if end > from {
            let range = NSRange(location: from, length: end - from)
            store(buffer.vimRegister(of: range, linewise: false), command.register, isDelete: true)
            buffer.vimReplace(range, with: "")
        }
        buffer.vimSelection = NSRange(location: from, length: 0)
        startTyping(command)
    }

    func replaceCharacter(_ character: Character, _ command: MacVimCommand) {
        guard buffer.vimIsEditable else { return }
        if mode.isVisual {
            let range = mode == .visualLine ? text.lines(from: anchor, to: head) : visualRange
            transform(range) { $0 == "\n" ? $0 : String(character) }
            endVisual(at: range.location)
            return
        }
        let from = cursor
        var end = from
        for _ in 0..<command.times {
            guard end < text.lineEnd(from) else { return }
            end = text.next(end)
        }
        var positions: [Int] = []
        var position = from
        while position < end {
            positions.append(position)
            position = text.next(position)
        }
        for position in positions.reversed() {
            let range = NSRange(location: position, length: text.next(position) - position)
            buffer.vimReplace(range, with: String(character))
        }
        place(from + (positions.count - 1) * String(character).utf16.count)
        memory.lastChange = (command, "")
    }

    func toggleCase(_ command: MacVimCommand) {
        guard buffer.vimIsEditable else { return }
        let from = cursor
        guard let end = target(of: .right, from: from, count: command.count)?.index, end > from else { return }
        transform(NSRange(location: from, length: end - from), Self.swappedCase)
        place(end)
        memory.lastChange = (command, "")
    }

    func join(spaced: Bool, _ command: MacVimCommand) {
        guard buffer.vimIsEditable else { return }
        var times = max(command.times - 1, 1)
        if mode.isVisual {
            times = max(text.number(ofLineAt: max(anchor, head)) - text.number(ofLineAt: min(anchor, head)), 1)
            buffer.vimSelection = NSRange(location: min(anchor, head), length: 0)
            mode = .normal
        }
        let from = buffer.vimSelection.location
        var joint = from
        for _ in 0..<times {
            let end = text.lineEnd(from)
            guard end < text.length else { break }
            var after = end + 1
            while spaced, after < text.length, [" ", "\t"].contains(text.character(after)) { after += 1 }
            let needsSpace = spaced && end > text.lineStart(from) && after < text.length
                && ![" ", "\t"].contains(text.character(text.previous(end)))
                && !text.isLineFeed(after) && text.character(after) != ")"
            buffer.vimReplace(NSRange(location: end, length: after - end), with: needsSpace ? " " : "")
            joint = end
        }
        place(joint)
        memory.lastChange = (command, "")
    }

    func paste(below: Bool, _ command: MacVimCommand) {
        guard buffer.vimIsEditable, var register = register(command.register) else { return }
        if command.times > 1 {
            register.text = String(repeating: register.text, count: command.times)
            register.forms = [:]
        }
        if mode.isVisual {
            let linewise = mode == .visualLine
            var range = linewise ? text.lines(from: anchor, to: head) : visualRange
            if linewise, range.length > 0, text.isLineFeed(range.upperBound - 1) { range.length -= 1 }
            let replaced = buffer.vimRegister(of: range, linewise: linewise)
            mode = .normal
            if register.isLinewise {
                register.text = String(register.text.dropLast(register.text.hasSuffix("\n") ? 1 : 0))
                if !linewise { register.text = "\n" + register.text + "\n" }
            }
            buffer.vimPaste(register, over: range)
            // What was replaced takes the register, as in Vim.
            store(replaced, nil, isDelete: true)
            let end = range.location + (register.text as NSString).length
            place(register.text.contains("\n") ? range.location : text.previous(end))
            return
        }
        let from = cursor
        if register.isLinewise {
            buffer.vimPasteLines(register, below: below, at: from)
            place(text.firstNonBlank(buffer.vimSelection.location))
        } else {
            let position = below && from < text.lineEnd(from) ? text.next(from) : from
            buffer.vimPaste(register, over: NSRange(location: position, length: 0))
            let end = position + (register.text as NSString).length
            place(register.text.contains("\n") ? position : text.previous(end))
        }
        memory.lastChange = (command, "")
    }

    func history(_ times: Int, _ step: () -> Void) {
        let old = buffer.vimString
        for _ in 0..<times { step() }
        let new = buffer.vimString
        // The cursor goes to where the text changed.
        let same = zip(old.utf16, new.utf16).prefix { $0 == $1 }.count
        place(old == new ? buffer.vimSelection.location : same)
    }

    func add(_ amount: Int) {
        guard buffer.vimIsEditable else { return }
        let from = cursor
        let line = text.lines(from: from, to: from)
        let pattern = try? NSRegularExpression(pattern: "-?\\d+")
        guard let found = pattern?.matches(in: buffer.vimString, range: line).map(\.range)
                .first(where: { $0.upperBound > from }),
              let value = Int((buffer.vimString as NSString).substring(with: found)) else { return }
        let result = String(value &+ amount)
        buffer.vimReplace(found, with: result)
        place(found.location + result.utf16.count - 1)
        memory.lastChange = (MacVimCommand(register: nil, count: abs(amount), action: .add(amount.signum())), "")
    }
}
