@testable import MacKit
import XCTest

/// A plain text with a selection and a history, as a text view keeps them.
@MainActor
final class TestBuffer: MacVimBuffer {

    var vimString: String
    var vimSelection: NSRange
    var vimIsEditable = true
    private var undone: [(String, NSRange)] = []
    private var redone: [(String, NSRange)] = []

    init(marked: String) {
        let cursor = (marked as NSString).range(of: "|")
        vimString = marked.replacingOccurrences(of: "|", with: "", options: [], range: marked.range(of: "|"))
        vimSelection = NSRange(location: cursor.location == NSNotFound ? 0 : cursor.location, length: 0)
    }

    var marked: String {
        let string = NSMutableString(string: vimString)
        string.insert("|", at: min(vimSelection.location, string.length))
        return string as String
    }

    func vimReplace(_ range: NSRange, with string: String) {
        undone.append((vimString, vimSelection))
        redone = []
        vimString = (vimString as NSString).replacingCharacters(in: range, with: string)
        vimSelection = NSRange(location: range.location + (string as NSString).length, length: 0)
    }

    func vimVerticalMove(from index: Int, down: Bool, column: CGFloat?) -> (index: Int, column: CGFloat)? {
        let text = MacVimText(string: vimString as NSString)
        let start = text.lineStart(index)
        let kept = column ?? CGFloat(index - start)
        guard down ? text.lineEnd(index) < text.length : start > 0 else { return nil }
        let line = down ? text.lineEnd(index) + 1 : text.lineStart(start - 1)
        return (min(line + Int(kept), text.lineEnd(line)), kept)
    }

    func vimUndo() {
        guard let last = undone.popLast() else { return }
        redone.append((vimString, vimSelection))
        (vimString, vimSelection) = last
    }

    func vimRedo() {
        guard let next = redone.popLast() else { return }
        undone.append((vimString, vimSelection))
        (vimString, vimSelection) = next
    }
}
