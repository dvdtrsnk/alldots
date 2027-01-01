import Foundation

extension MacVimEngine {

    // MARK: - Moving
    struct Move {

        enum Kind {

            case exclusive, inclusive, linewise
        }

        var index: Int
        var kind: Kind = .exclusive
    }

    func move(_ motion: MacVimMotion, _ command: MacVimCommand) -> MacVimOutcome {
        let from = cursor
        if motion == .up || motion == .down {
            if !vertical(motion == .down, count: command.times), command.count == nil, mode == .normal {
                return .leave(motion == .down ? .down : .up)
            }
            return .handled
        }
        column = nil
        sticksToEnd = motion == .lineEnd
        guard let move = target(of: motion, from: from, count: command.count) else { return .handled }
        if mode.isVisual {
            head = motion == .lineEnd ? text.lineEnd(move.index) : text.clamped(move.index)
            showVisual()
        } else {
            place(move.index)
        }
        return .handled
    }

    /// `j` and `k` move over the shown lines and keep their column. Answers whether they moved.
    func vertical(_ down: Bool, count: Int) -> Bool {
        var position = cursor
        var moved = false
        for _ in 0..<count {
            guard let next = buffer.vimVerticalMove(from: position, down: down, column: column) else { break }
            position = next.index
            column = next.column
            moved = true
        }
        guard moved else { return false }
        if sticksToEnd { position = text.lastColumn(position) }
        if mode.isVisual {
            head = text.clamped(position)
            showVisual()
        } else {
            place(position)
        }
        return true
    }

    func scroll(lines: Int) {
        if !vertical(lines > 0, count: abs(lines)) { show(shownSelection) }
    }

    /// Where `motion` goes from `from`; nil when it cannot go.
    func target(of motion: MacVimMotion, from: Int, count: Int?) -> Move? {
        let text = text
        let times = max(count ?? 1, 1)
        if let move = lineTarget(of: motion, from: from, count: count) { return move }
        if let move = wordTarget(of: motion, from: from, times: times) { return move }
        switch motion {
        case .left:
            var index = from
            for _ in 0..<times where index > text.lineStart(from) { index = text.previous(index) }
            return Move(index: index)
        case .right:
            var index = from
            for _ in 0..<times where index < text.lineEnd(from) { index = text.next(index) }
            return Move(index: index)
        case .find, .repeatFind: return findTarget(of: motion, from: from, times: times)
        case .bracket: return text.matchingBracket(from).map { Move(index: $0, kind: .inclusive) }
        case .paragraph(let forward):
            return Move(index: repeated(times, from) { forward ? text.nextParagraph($0) : text.previousParagraph($0) })
        case .sentence(let forward):
            return Move(index: repeated(times, from) { forward ? text.nextSentence($0) : text.previousSentence($0) })
        case .mark, .search, .wordUnderCursor, .searchFor:
            return recallTarget(of: motion, from: from, times: times)
        case .up, .down, .wordNext, .wordEnd, .wordBack, .wordBackEnd, .lineStart, .firstNonBlank, .lineEnd,
             .column, .lineDown, .lineUp, .currentLine, .textStart, .textEnd:
            return nil
        }
    }

    /// `f`, `t` and their repeats.
    private func findTarget(of motion: MacVimMotion, from: Int, times: Int) -> Move? {
        switch motion {
        case .find(let character, let forward, let till):
            let search = MacVimText.Find(target: character, forward: forward, till: till)
            memory.lastFind = search
            return find(search, from: from, count: times, repeated: false)
        case .repeatFind(let reversed):
            guard let last = memory.lastFind else { return nil }
            let search = MacVimText.Find(target: last.target, forward: last.forward != reversed, till: last.till)
            return find(search, from: from, count: times, repeated: true)
        case .left, .right, .up, .down, .wordNext, .wordEnd, .wordBack, .wordBackEnd, .lineStart,
             .firstNonBlank, .lineEnd, .column, .lineDown, .lineUp, .currentLine, .textStart, .textEnd,
             .bracket, .paragraph, .sentence, .mark, .search, .wordUnderCursor, .searchFor:
            return nil
        }
    }

    /// The motions to a mark or to what is searched for.
    private func recallTarget(of motion: MacVimMotion, from: Int, times: Int) -> Move? {
        let text = text
        switch motion {
        case .mark(let name, let linewise):
            guard let mark = marks[name] else {
                message = .markNotSet
                return nil
            }
            let index = min(mark, text.length)
            return Move(index: linewise ? text.firstNonBlank(index) : index, kind: linewise ? .linewise : .exclusive)
        case .search(let reversed):
            guard let last = memory.lastSearch else { return nil }
            return search(last.pattern, forward: last.forward != reversed, from: from, count: times)
        case .wordUnderCursor(let forward): return searchWord(from: from, forward: forward, count: times)
        case .searchFor(let pattern, let forward):
            memory.lastSearch = (pattern, forward)
            return search(pattern, forward: forward, from: from, count: times)
        case .left, .right, .up, .down, .wordNext, .wordEnd, .wordBack, .wordBackEnd, .lineStart,
             .firstNonBlank, .lineEnd, .column, .lineDown, .lineUp, .currentLine, .textStart, .textEnd,
             .find, .repeatFind, .bracket, .paragraph, .sentence:
            return nil
        }
    }

    /// The motions that are about lines; nil for another one.
    private func lineTarget(of motion: MacVimMotion, from: Int, count: Int?) -> Move? {
        let text = text
        let times = max(count ?? 1, 1)
        switch motion {
        case .up, .down:
            return Move(index: text.line(from, offsetBy: motion == .down ? times : -times), kind: .linewise)
        case .lineStart: return Move(index: text.lineStart(from))
        case .firstNonBlank: return Move(index: text.firstNonBlank(from))
        case .column:
            var index = text.lineStart(from)
            for _ in 1..<times where index < text.lineEnd(from) { index = text.next(index) }
            return Move(index: index)
        case .lineEnd:
            let start = text.line(from, offsetBy: times - 1)
            return Move(index: text.lastColumn(start), kind: .inclusive)
        case .lineDown, .lineUp:
            let start = text.line(from, offsetBy: motion == .lineDown ? times : -times)
            return Move(index: text.firstNonBlank(start), kind: .linewise)
        case .currentLine:
            return Move(index: text.firstNonBlank(text.line(from, offsetBy: times - 1)), kind: .linewise)
        case .textStart:
            return Move(index: text.firstNonBlank(text.start(ofLine: count ?? 1)), kind: .linewise)
        case .textEnd:
            return Move(index: text.firstNonBlank(text.start(ofLine: count ?? text.lineCount)), kind: .linewise)
        case .left, .right, .wordNext, .wordEnd, .wordBack, .wordBackEnd, .find, .repeatFind, .bracket,
             .paragraph, .sentence, .mark, .search, .wordUnderCursor, .searchFor:
            return nil
        }
    }

    private func wordTarget(of motion: MacVimMotion, from: Int, times: Int) -> Move? {
        let text = text
        switch motion {
        case .wordNext(let big): return Move(index: repeated(times, from) { text.nextWordStart($0, big: big) })
        case .wordEnd(let big):
            return Move(index: repeated(times, from) { text.nextWordEnd($0, big: big) }, kind: .inclusive)
        case .wordBack(let big): return Move(index: repeated(times, from) { text.previousWordStart($0, big: big) })
        case .wordBackEnd(let big):
            return Move(index: repeated(times, from) { text.previousWordEnd($0, big: big) }, kind: .inclusive)
        case .left, .right, .up, .down, .lineStart, .firstNonBlank, .lineEnd, .column, .lineDown, .lineUp,
             .currentLine, .textStart, .textEnd, .find, .repeatFind, .bracket, .paragraph, .sentence, .mark,
             .search, .wordUnderCursor, .searchFor:
            return nil
        }
    }

    func repeated(_ times: Int, _ from: Int, _ step: (Int) -> Int) -> Int {
        (0..<times).reduce(from) { index, _ in step(index) }
    }

    func find(_ search: MacVimText.Find, from: Int, count: Int, repeated: Bool) -> Move? {
        text.find(search, from: from, count: count, repeated: repeated)
            .map { Move(index: $0, kind: search.forward ? .inclusive : .exclusive) }
    }

    // MARK: - Search
    func matches(of pattern: String) -> [NSRange] {
        // Without a capital in the pattern the case does not matter, as with 'smartcase'.
        var options: NSRegularExpression.Options = [.anchorsMatchLines]
        if pattern == pattern.lowercased() { options.insert(.caseInsensitive) }
        let expression = (try? NSRegularExpression(pattern: pattern, options: options))
            ?? (try? NSRegularExpression(
                pattern: NSRegularExpression.escapedPattern(for: pattern), options: options
            ))
        let range = NSRange(location: 0, length: text.length)
        return expression?.matches(in: buffer.vimString, range: range).map(\.range).filter { $0.length > 0 } ?? []
    }

    func search(_ pattern: String, forward: Bool, from: Int, count: Int) -> Move? {
        let found = matches(of: pattern).map(\.location)
        guard !found.isEmpty else {
            message = .patternNotFound(pattern)
            return nil
        }
        var index = from
        for _ in 0..<count {
            index = forward
                ? found.first { $0 > index } ?? found[0]
                : found.last { $0 < index } ?? found[found.count - 1]
        }
        return Move(index: index)
    }

    func searchWord(from: Int, forward: Bool, count: Int) -> Move? {
        let line = text.lineEnd(from)
        var position = from
        while position < line, !isWordCharacter(position) { position = text.next(position) }
        guard position < line, let range = text.textObject("w", around: false, at: position) else { return nil }
        let word = (buffer.vimString as NSString).substring(with: range)
        let pattern = "\\b\(NSRegularExpression.escapedPattern(for: word))\\b"
        memory.lastSearch = (pattern, forward)
        return search(pattern, forward: forward, from: forward ? position : range.location, count: count)
    }

    func isWordCharacter(_ index: Int) -> Bool {
        text.character(index).unicodeScalars.first.map(CharacterSet.alphanumerics.contains) ?? false
    }

    // MARK: - The line after : / ?
    func typeCommandLine(_ key: MacVimKey) -> MacVimOutcome {
        guard var line = commandLine else { return .handled }
        switch key.code {
        case .escape:
            commandLine = nil
        case .return:
            commandLine = nil
            return submit(line)
        case .backspace:
            line.removeLast()
            commandLine = line.isEmpty ? nil : line
        case .space: commandLine = line + " "
        case .character(let character) where !key.isControl: commandLine = line + String(character)
        default: break
        }
        return .handled
    }

    func submit(_ line: String) -> MacVimOutcome {
        let sign = line.first
        let body = String(line.dropFirst())
        if sign == ":" { return run(ex: body) }
        let forward = sign == "/"
        let pattern = body.isEmpty ? memory.lastSearch?.pattern ?? "" : body
        guard !pattern.isEmpty else { return .handled }
        memory.lastSearch = (pattern, forward)
        if let move = search(pattern, forward: forward, from: cursor, count: 1) {
            if mode.isVisual {
                head = move.index
                showVisual()
            } else {
                place(move.index)
            }
        }
        return .handled
    }

    func run(ex line: String) -> MacVimOutcome {
        var line = line.trimmingCharacters(in: .whitespaces)
        if let number = Int(line) {
            endVisual(at: text.firstNonBlank(text.start(ofLine: number)))
            return .handled
        }
        if ["q", "q!", "wq", "x"].contains(line) { return .leave(nil) }
        if ["w", "noh", "nohlsearch", ""].contains(line) { return .handled }
        let isWhole = line.hasPrefix("%")
        if isWhole || line.hasPrefix("'<,'>") { line = String(line.dropFirst(isWhole ? 1 : 5)) }
        if line.hasPrefix("s"), line.count > 1, substituteText(String(line.dropFirst()), isWhole: isWhole) {
            return .handled
        }
        message = .notACommand(line)
        return .handled
    }

    /// `:s/pattern/replacement/g` on the line, the visual selection, or with `%` the whole text.
    func substituteText(_ arguments: String, isWhole: Bool) -> Bool {
        guard buffer.vimIsEditable, let separator = arguments.first, !separator.isLetter, !separator.isNumber
        else { return false }
        let parts = arguments.dropFirst().split(separator: separator, omittingEmptySubsequences: false).map(String.init)
        guard parts.count >= 2, !parts[0].isEmpty, let expression = try? NSRegularExpression(
            pattern: parts[0],
            options: parts.count > 2 && parts[2].contains("i") ? [.anchorsMatchLines, .caseInsensitive]
                : [.anchorsMatchLines]
        ) else { return false }
        let isGlobal = parts.count > 2 && parts[2].contains("g")
        let scope: NSRange = if isWhole {
            NSRange(location: 0, length: text.length)
        } else if mode.isVisual {
            text.lines(from: anchor, to: head)
        } else {
            text.lines(from: cursor, to: cursor)
        }
        var found: [NSTextCheckingResult] = []
        var lines: Set<Int> = []
        for match in expression.matches(in: buffer.vimString, range: scope) {
            if isGlobal || lines.insert(text.lineStart(match.range.location)).inserted { found.append(match) }
        }
        guard !found.isEmpty else {
            message = .patternNotFound(parts[0])
            return true
        }
        // `$` is a character like any other in Vim and a group in a template.
        let literal = parts[1].replacingOccurrences(of: "\\$", with: "$").replacingOccurrences(of: "$", with: "\\$")
        let template = literal.replacingOccurrences(of: "\\\\(\\d)", with: "\\$$1", options: .regularExpression)
        for match in found.reversed() {
            let replacement = expression.replacementString(
                for: match, in: buffer.vimString, offset: 0, template: template
            )
            buffer.vimReplace(match.range, with: replacement)
        }
        endVisual(at: found[0].range.location)
        message = .substitutions(found.count)
        return true
    }
}
