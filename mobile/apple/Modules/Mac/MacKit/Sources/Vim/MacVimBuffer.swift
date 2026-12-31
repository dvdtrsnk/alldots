import Foundation

/// What a register holds: the text, whether it is whole lines, and the forms the buffer it came from needs to put it
/// back with its formats.
public struct MacVimRegister: Equatable {

    public var text: String
    public var isLinewise: Bool
    public var forms: [String: Data]

    public init(text: String, isLinewise: Bool, forms: [String: Data] = [:]) {
        self.text = text
        self.isLinewise = isLinewise
        self.forms = forms
    }
}

/// The text the Vim mode edits. Lines are divided by line feeds, the last one has none. A range of whole lines that
/// reaches one past the text covers its empty last line.
@MainActor
public protocol MacVimBuffer: AnyObject {

    var vimString: String { get }
    var vimSelection: NSRange { get set }
    var vimIsEditable: Bool { get }

    /// Replaces `range` by `string` as one edit.
    func vimReplace(_ range: NSRange, with string: String)
    /// The position one shown line below or above `index`, in the column `column` of an earlier step; nil past the
    /// first and the last shown line. Answers the column to keep.
    func vimVerticalMove(from index: Int, down: Bool, column: CGFloat?) -> (index: Int, column: CGFloat)?
    func vimUndo()
    func vimRedo()

    /// What `range` holds, for a register.
    func vimRegister(of range: NSRange, linewise: Bool) -> MacVimRegister
    /// Removes `range`; for whole lines it holds the line feed that ends the last of them.
    func vimDelete(_ range: NSRange, linewise: Bool)
    /// Puts whole lines under or above the line of `index`.
    func vimPasteLines(_ register: MacVimRegister, below: Bool, at index: Int)
    /// Puts text of a register in the place of `range`.
    func vimPaste(_ register: MacVimRegister, over range: NSRange)
    /// Opens an empty line under or above the line of `index` and puts the caret into it.
    func vimOpenLine(below: Bool, at index: Int)
    /// Indents (`delta` 1) or outdents (-1) the lines of `range`.
    func vimIndent(_ range: NSRange, by delta: Int)
    /// What Return means on the place of the caret beyond moving, such as following a link. Answers whether it did.
    func vimActivate() -> Bool
    /// The keys a text view would read in insert mode, for a replayed macro.
    func vimType(_ key: MacVimKey)
}

// MARK: - Plain text
public extension MacVimBuffer {

    func vimRegister(of range: NSRange, linewise: Bool) -> MacVimRegister {
        let string = vimString as NSString
        var text = string.substring(with: NSIntersectionRange(range, NSRange(location: 0, length: string.length)))
        if linewise, !text.hasSuffix("\n") { text += "\n" }
        return MacVimRegister(text: text, isLinewise: linewise)
    }

    func vimDelete(_ range: NSRange, linewise: Bool) {
        let string = vimString as NSString
        let reachesPast = range.upperBound > string.length
        var range = NSRange(location: range.location, length: min(range.upperBound, string.length) - range.location)
        // The last line has no line feed after it, so the one before it goes.
        if linewise, range.upperBound == string.length, range.location > 0,
           reachesPast || range.length == 0 || string.character(at: range.upperBound - 1) != 10 {
            range = NSRange(location: range.location - 1, length: range.length + 1)
        }
        vimReplace(range, with: "")
    }

    func vimPasteLines(_ register: MacVimRegister, below: Bool, at index: Int) {
        let text = MacVimText(string: vimString as NSString)
        let body = register.text.hasSuffix("\n") ? String(register.text.dropLast()) : register.text
        if below {
            let end = text.lineEnd(index)
            vimReplace(NSRange(location: end, length: 0), with: "\n" + body)
            vimSelection = NSRange(location: end + 1, length: 0)
        } else {
            let start = text.lineStart(index)
            vimReplace(NSRange(location: start, length: 0), with: body + "\n")
            vimSelection = NSRange(location: start, length: 0)
        }
    }

    func vimPaste(_ register: MacVimRegister, over range: NSRange) {
        vimReplace(range, with: register.text)
    }

    func vimOpenLine(below: Bool, at index: Int) {
        let text = MacVimText(string: vimString as NSString)
        let position = below ? text.lineEnd(index) : text.lineStart(index)
        let indent = (vimString as NSString).substring(with: NSRange(
            location: text.lineStart(index), length: text.firstNonBlank(index) - text.lineStart(index)
        ))
        vimReplace(NSRange(location: position, length: 0), with: below ? "\n" + indent : indent + "\n")
        let caret = position + (below ? 1 : 0) + (indent as NSString).length
        vimSelection = NSRange(location: caret, length: 0)
    }

    func vimIndent(_ range: NSRange, by delta: Int) {
        let text = MacVimText(string: vimString as NSString)
        var starts: [Int] = []
        var position = text.lineStart(range.location)
        repeat {
            starts.append(position)
            position = text.lineEnd(position) + 1
        } while position < range.upperBound && position <= text.length
        for start in starts.reversed() {
            let current = vimString as NSString
            if delta > 0 {
                let line = MacVimText(string: current)
                guard line.lineEnd(start) > start else { continue }
                vimReplace(NSRange(location: start, length: 0), with: "\t")
            } else {
                var length = 0
                while length < 4, start + length < current.length {
                    let code = current.character(at: start + length)
                    if code == 9 { length += 1; break }
                    if code != 32 { break }
                    length += 1
                }
                if length > 0 { vimReplace(NSRange(location: start, length: length), with: "") }
            }
        }
    }

    func vimActivate() -> Bool { false }

    func vimType(_ key: MacVimKey) {
        let selection = vimSelection
        switch key.code {
        case .character(let character) where !key.isControl:
            vimReplace(selection, with: String(character))
            vimSelection = NSRange(location: selection.location + String(character).utf16.count, length: 0)
        case .space:
            vimReplace(selection, with: " ")
            vimSelection = NSRange(location: selection.location + 1, length: 0)
        case .return:
            vimReplace(selection, with: "\n")
            vimSelection = NSRange(location: selection.location + 1, length: 0)
        case .tab:
            vimReplace(selection, with: "\t")
            vimSelection = NSRange(location: selection.location + 1, length: 0)
        case .backspace where selection.location > 0 || selection.length > 0:
            let text = MacVimText(string: vimString as NSString)
            let start = selection.length > 0 ? selection.location : text.previous(selection.location)
            vimReplace(NSRange(location: start, length: selection.upperBound - start), with: "")
            vimSelection = NSRange(location: start, length: 0)
        default: break
        }
    }
}
