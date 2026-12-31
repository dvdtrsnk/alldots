@testable import MacKit
import XCTest

@MainActor
final class MacVimEngineTests: XCTestCase {

    /// The text before, with `|` in front of the character under the cursor; the keys; and the text after.
    struct Case {

        let keys: String
        let before: String
        let after: String
        let line: UInt

        init(_ keys: String, _ before: String, _ after: String, line: UInt = #line) {
            self.keys = keys
            self.before = before
            self.after = after
            self.line = line
        }
    }

    func check(_ cases: [Case]) {
        for test in cases {
            let buffer = TestBuffer(marked: test.before)
            let memory = MacVimMemory()
            let engine = MacVimEngine(buffer: buffer, memory: memory)
            press(test.keys, engine, buffer)
            XCTAssertEqual(buffer.marked, test.after, "keys \(test.keys) on \(test.before)", line: test.line)
        }
    }

    /// `⎋` is Escape, `⏎` Return, `⌫` Delete backward, `^x` Control with x.
    private func press(_ keys: String, _ engine: MacVimEngine, _ buffer: TestBuffer) {
        var isControl = false
        for character in keys {
            if character == "⌃" {
                isControl = true
                continue
            }
            let key: MacVimKey = switch character {
            case "⎋": MacVimKey(.escape)
            case "⏎": MacVimKey(.return)
            case "⌫": MacVimKey(.backspace)
            case " ": MacVimKey(.space)
            default: MacVimKey(character, isControl: isControl)
            }
            isControl = false
            if engine.handle(key) == .passThrough, engine.mode.isTyping { buffer.vimType(key) }
        }
    }

    func testHorizontalAndLineMotions() {
        check([
            Case("l", "|abc", "a|bc"),
            Case("lll", "|abc", "ab|c"),
            Case("2l", "|abcd", "ab|cd"),
            Case("h", "|abc", "|abc"),
            Case("h", "ab|c", "a|bc"),
            Case("0", "  ab|c", "|  abc"),
            Case("^", "  ab|c", "  |abc"),
            Case("$", "|abc\ndef", "ab|c\ndef"),
            Case("2$", "|abc\ndef", "abc\nde|f"),
            Case("j", "a|bc\ndef", "abc\nd|ef"),
            Case("k", "abc\nd|ef", "a|bc\ndef"),
            Case("j", "abc|d\nx\nlonger", "abcd\n|x\nlonger"),
            Case("jj", "abc|d\nx\nlonger", "abcd\nx\nlon|ger"),
            Case("$j", "|ab\nlonger", "ab\nlonge|r"),
            Case("G", "|a\nb\n  c", "a\nb\n  |c"),
            Case("gg", "a\nb\n|c", "|a\nb\nc"),
            Case("2G", "|a\nb\nc", "a\n|b\nc"),
            Case("3|", "|abcdef", "ab|cdef"),
            Case("⏎", "|a\n  b", "a\n  |b")
        ])
    }

    func testWordMotions() {
        check([
            Case("w", "|foo bar.baz", "foo |bar.baz"),
            Case("ww", "|foo bar.baz", "foo bar|.baz"),
            Case("W", "|bar.baz qux", "bar.baz |qux"),
            Case("w", "fo|o\n\nx", "foo\n|\nx"),
            Case("e", "|foo bar", "fo|o bar"),
            Case("ee", "|foo bar", "foo ba|r"),
            Case("b", "foo ba|r", "foo |bar"),
            Case("bb", "foo ba|r", "|foo bar"),
            Case("B", "a.b c|d", "a.b |cd"),
            Case("ge", "foo |bar", "fo|o bar"),
            Case("w", "|příliš žluťoučký kůň", "příliš |žluťoučký kůň"),
            Case("e", "|příliš žluťoučký", "příli|š žluťoučký"),
            Case("l", "|👨‍👩‍👧x", "👨‍👩‍👧|x"),
            Case("3w", "|a b c d", "a b c |d")
        ])
    }

    func testFindAndBrackets() {
        check([
            Case("fc", "|abcabc", "ab|cabc"),
            Case("2fc", "|abcabc", "abcab|c"),
            Case("tc", "|abcabc", "a|bcabc"),
            Case("tc;", "|abcabc", "abca|bc"),
            Case("Fa", "abcab|c", "abc|abc"),
            Case("Ta", "abcab|c", "abca|bc"),
            Case("fc;,", "|abcabc", "ab|cabc"),
            Case("fz", "|abc", "|abc"),
            Case("%", "|(a(b)c)", "(a(b)c|)"),
            Case("%%", "|(a(b)c)", "|(a(b)c)"),
            Case("%", "x |[y]", "x [y|]"),
            Case("}", "|a\nb\n\nc", "a\nb\n|\nc"),
            Case("{", "a\n\nb\n|c", "a\n|\nb\nc"),
            Case(")", "|One. Two.", "One. |Two."),
            Case("(", "One. Tw|o.", "One. |Two.")
        ])
    }

    func testDeleting() {
        check([
            Case("x", "a|bc", "a|c"),
            Case("x", "ab|c", "a|b"),
            Case("x", "|", "|"),
            Case("3x", "|abcde", "|de"),
            Case("9x", "a|bc", "|a"),
            Case("X", "ab|c", "a|c"),
            Case("dw", "|foo bar", "|bar"),
            Case("dw", "foo |bar", "foo| "),
            Case("dw", "foo |bar\nbaz", "foo| \nbaz"),
            Case("2dw", "|a b c", "|c"),
            Case("d2w", "|a b c", "|c"),
            Case("de", "|foo bar", "| bar"),
            Case("db", "foo ba|r", "foo |r"),
            Case("d$", "ab|cd\ne", "a|b\ne"),
            Case("D", "ab|cd\ne", "a|b\ne"),
            Case("d0", "ab|cd", "|cd"),
            Case("dd", "a\n|b\nc", "a\n|c"),
            Case("dd", "a\nb\n|c", "a\n|b"),
            Case("dd", "|a", "|"),
            Case("dd", "a\n|\nc", "a\n|c"),
            Case("2dd", "|a\nb\nc", "|c"),
            Case("9dd", "a\n|b\nc", "|a"),
            Case("dj", "a\n|b\nc\nd", "a\n|d"),
            Case("dk", "a\nb\n|c\nd", "a\n|d"),
            Case("dG", "a\n|b\nc", "|a"),
            Case("dgg", "a\n|b\nc", "|c"),
            Case("dfc", "|abcd", "|d"),
            Case("dtc", "|abcd", "|cd"),
            Case("diw", "foo b|ar baz", "foo | baz"),
            Case("daw", "foo b|ar baz", "foo |baz"),
            Case("daw", "foo ba|r", "fo|o"),
            Case("di\"", "say \"he|llo\" now", "say \"|\" now"),
            Case("da\"", "say \"he|llo\" now", "say |now"),
            Case("di(", "f(a|, b)", "f(|)"),
            Case("da)", "f(a|, b)!", "f|!"),
            Case("dib", "f((a) |b)", "f(|)"),
            Case("di{", "{\n |x\n}", "{|}"),
            Case("di[", "[a|bc]", "[|]"),
            Case("di<", "<ta|g>", "<|>"),
            Case("dip", "a\n|b\n\nc", "|\nc"),
            Case("dap", "a\n|b\n\nc", "|c"),
            Case("das", "One. Tw|o. Three.", "One. |Three."),
            Case("d%", "|(ab)c", "|c")
        ])
    }

    func testChangingAndTyping() {
        check([
            Case("ix⎋", "a|b", "a|xb"),
            Case("ax⎋", "|ab", "a|xb"),
            Case("Ix⎋", "  a|b", "  |xab"),
            Case("Ax⎋", "|ab", "ab|x"),
            Case("ox⎋", "|a\nb", "a\n|x\nb"),
            Case("Ox⎋", "a\n|b", "a\n|x\nb"),
            Case("o⎋", "  |a", "  a\n | "),
            Case("cwnew⎋", "|foo bar", "ne|w bar"),
            Case("cwX⎋", "f|oo bar", "f|X bar"),
            Case("cwX⎋", "foo| bar", "foo|Xbar"),
            Case("ceX⎋", "|foo bar", "|X bar"),
            Case("c$X⎋", "a|bc", "a|X"),
            Case("CX⎋", "a|bc", "a|X"),
            Case("ccX⎋", "a\n|bc\nd", "a\n|X\nd"),
            Case("SX⎋", "a\nb|c", "a\n|X"),
            Case("ciwX⎋", "a f|oo b", "a |X b"),
            Case("sX⎋", "a|bc", "a|Xc"),
            Case("2sX⎋", "|abc", "|Xc"),
            Case("rz", "a|bc", "a|zc"),
            Case("3rz", "|abcd", "zz|zd"),
            Case("9rz", "a|bc", "a|bc"),
            Case("Rxy⎋", "|abc", "x|yc"),
            Case("Rxyz⎋", "a|b", "axy|z"),
            Case("~", "|abc", "A|bc"),
            Case("3~", "|aBc", "Ab|C"),
            Case("i⌫⎋", "ab|c", "|ac"),
            Case("A⌃w⎋", "|foo bar", "foo| "),
            Case("A⌃u⎋", "|foo", "|"),
            Case("i⌃oxy⎋", "ab|c", "ab|y"),
            Case("3i-⎋", "|a", "--|-a"),
            Case("aÁě⎋", "|x", "xÁ|ě")
        ])
    }

    func testYankPasteAndRegisters() {
        check([
            Case("yyp", "|a\nb", "a\n|a\nb"),
            Case("yyP", "a\n|b", "a\n|b\nb"),
            Case("Yp", "a\n|b", "a\nb\n|b"),
            Case("ddp", "|a\nb", "b\n|a"),
            Case("yy2p", "|a", "a\n|a\na"),
            Case("ywP", "|foo bar", "foo| foo bar"),
            Case("y$p", "a|bc", "abb|cc"),
            Case("xp", "|ab", "b|a"),
            Case("\"ayyj\"ap", "|a\nb", "a\nb\n|a"),
            Case("\"ayyj\"byy\"ap", "|a\nb", "a\nb\n|a"),
            Case("\"ayyj\"Ayy\"ap", "|a\nb", "a\nb\n|a\nb"),
            Case("yyj\"_ddP", "|a\nb\nc", "a\n|a\nc"),
            Case("yyjddP", "|a\nb\nc", "a\n|b\nc"),
            Case("yyjdd\"0P", "|a\nb\nc", "a\n|a\nc"),
            Case("yjp", "|a\nb\nc", "a\n|a\nb\nb\nc")
        ])
    }
}

// MARK: - Modes, registers and leaving
extension MacVimEngineTests {

    func testVisualMode() {
        check([
            Case("vlld", "|abcd", "|d"),
            Case("vhd", "ab|cd", "a|d"),
            Case("vlohd", "a|bcd", "|d"),
            Case("Vd", "a\n|b\nc", "a\n|c"),
            Case("Vjd", "|a\nb\nc", "|c"),
            Case("veU", "|foo bar", "|FOO bar"),
            Case("VU", "a|b\ncd", "|AB\ncd"),
            Case("v$~", "|aBc", "|AbC"),
            Case("viwcX⎋", "a f|oo b", "a |X b"),
            Case("vi(d", "f(a|b)", "f(|)"),
            Case("vipd", "|a\nb\n\nc", "|\nc"),
            Case("vlrz", "a|bcd", "a|zzd"),
            Case("Vyp", "|a\nb", "a\n|a\nb"),
            Case("yiwwviwp", "|foo bar", "foo fo|o"),
            Case("vj\"_d", "a|b\ncd", "|a"),
            Case("vv x", "|ab", "|a"),
            Case("V⎋x", "a|b", "|a"),
            Case("v0d", "ab|c", "|"),
            Case("vGd", "a|b\ncd", "a|d"),
            Case("Vjj>", "|a\nb\nc", "\t|a\n\tb\n\tc")
        ])
    }

    func testIndentJoinAndNumbers() {
        check([
            Case(">>", "|a", "\t|a"),
            Case("<<", "\t|a", "|a"),
            Case("<<", "    |a", "|a"),
            Case("2>>", "|a\nb", "\t|a\n\tb"),
            Case(">j", "|a\nb", "\t|a\n\tb"),
            Case("J", "|a\nb", "a| b"),
            Case("J", "|a\n   b", "a| b"),
            Case("3J", "|a\nb\nc", "a b| c"),
            Case("J", "|a ", "|a "),
            Case("gJ", "|a\n b", "a| b"),
            Case("⌃a", "x |9 y", "x 1|0 y"),
            Case("⌃x", "|10", "|9"),
            Case("5⌃a", "v|1", "v|6"),
            Case("guiw", "F|OO", "|foo"),
            Case("gUw", "|foo bar", "|FOO bar"),
            Case("g~iw", "F|oo", "|fOO"),
            Case("guu", "A|B\nC", "|ab\nC")
        ])
    }

    func testSearchMarksAndEx() {
        check([
            Case("/bar⏎", "|foo bar bar", "foo |bar bar"),
            Case("/bar⏎n", "|foo bar bar", "foo bar |bar"),
            Case("/bar⏎nn", "|foo bar bar", "foo |bar bar"),
            Case("/bar⏎N", "|foo bar bar", "foo bar |bar"),
            Case("?foo⏎", "foo x |y", "|foo x y"),
            Case("/Bar⏎", "|bar Bar", "bar |Bar"),
            Case("/zzz⏎", "|abc", "|abc"),
            Case("/a(⏎", "|x a( y", "x |a( y"),
            Case("/ba⌫⌫⌫", "|ab", "|ab"),
            Case("/b⎋x", "|ab", "|b"),
            Case("*", "|foo x foo", "foo x |foo"),
            Case("#", "foo x f|oo", "|foo x foo"),
            Case("d/bar⏎", "|foo bar", "|bar"),
            Case("y/bar⏎P", "|foo bar", "foo| foo bar"),
            Case("d/zzz⏎", "|foo", "|foo"),
            Case("majj'a", "  a|b\nc\nd", "  |ab\nc\nd"),
            Case("majj`a", "  a|b\nc\nd", "  a|b\nc\nd"),
            Case("maggd'a", "|a\nb\nc", "|b\nc"),
            Case(":2⏎", "|a\nb\nc", "a\n|b\nc"),
            Case(":s/a/x/⏎", "|aaa\naaa", "|xaa\naaa"),
            Case(":s/a/x/g⏎", "|aaa\naaa", "|xxx\naaa"),
            Case(":%s/a/x/g⏎", "|aa\naa", "|xx\nxx"),
            Case(":%s/(a)(b)/\\2\\1/⏎", "|ab", "|ba"),
            Case("Vj:s/a/x/⏎", "|a\na\na", "|x\nx\na")
        ])
    }

    func testRepeatUndoAndMacros() {
        check([
            Case("x.", "|abc", "|c"),
            Case("dw..", "|a b c d", "|d"),
            Case("dd.", "|a\nb\nc", "|c"),
            Case("ix⎋.", "|a", "|xxa"),
            Case("A;⎋j.", "|a\nb", "a;\nb|;"),
            Case("cwX⎋w.", "|aa bb", "X |X"),
            Case("3x.", "|abcdefg", "|g"),
            Case("x2.", "|abcde", "|de"),
            Case("rzl.", "|abc", "z|zc"),
            Case(">>.", "|a", "\t\t|a"),
            Case("xu", "a|bc", "a|bc"),
            Case("xu⌃r", "a|bc", "a|c"),
            Case("ddxuu", "|ab\ncd", "|ab\ncd"),
            Case("qaA;⎋jq@a", "|a\nb\nc", "a;\nb;\n|c"),
            Case("qaxq@a@@", "|abcd", "|d"),
            Case("qaxq2@a", "|abcd", "|d")
        ])
    }

    func testEmptyTextSurvivesEveryCommand() {
        let commands = [
            "h", "j", "k", "l", "w", "b", "e", "ge", "0", "^", "$", "gg", "G", "%", "{", "}", "(", ")", "x", "X",
            "dw", "dd", "dj", "cwx⎋", "ccx⎋", "yy", "p", "P", "J", "~", "rz", "diw", "di(", "da\"", "dip", "das",
            "vd", "Vd", "viwd", ">>", "<<", "⌃a", "*", "#", "n", "fx", "u", ".", "@a", "'a", "s", "S", "D", "C",
            "o⎋", "O⎋", "R⎋", "gv", "⌃d", "⌃u", "zz"
        ]
        for command in commands {
            let buffer = TestBuffer(marked: "|")
            let engine = MacVimEngine(buffer: buffer, memory: MacVimMemory())
            press(command, engine, buffer)
            XCTAssertFalse(buffer.vimString.contains("\u{0}"), command)
        }
    }

    func testKeysThatLeaveTheText() {
        let buffer = TestBuffer(marked: "|a\nb")
        let engine = MacVimEngine(buffer: buffer, memory: MacVimMemory())
        XCTAssertEqual(engine.handle(MacVimKey("k")), .leave(.up))
        XCTAssertEqual(engine.handle(MacVimKey("j")), .handled)
        XCTAssertEqual(engine.handle(MacVimKey("j")), .leave(.down))
        XCTAssertEqual(engine.handle(MacVimKey(.escape)), .leave(nil))
        XCTAssertEqual(engine.handle(MacVimKey("v")), .handled)
        XCTAssertEqual(engine.handle(MacVimKey("j")), .handled)
        XCTAssertEqual(engine.handle(MacVimKey(.escape)), .handled)
        XCTAssertEqual(engine.mode, .normal)
        XCTAssertEqual(engine.handle(MacVimKey("d")), .handled)
        XCTAssertEqual(engine.handle(MacVimKey(.escape)), .handled)
        XCTAssertEqual(engine.pending, "")
    }

    func testReadOnlyTextMovesSelectsAndYanksOnly() {
        let buffer = TestBuffer(marked: "|abc def")
        buffer.vimIsEditable = false
        let engine = MacVimEngine(buffer: buffer, memory: MacVimMemory())
        press("xddcwrzipPJ>>~", engine, buffer)
        XCTAssertEqual(buffer.vimString, "abc def")
        press("0wyiw", engine, buffer)
        XCTAssertEqual(engine.mode, .normal)
    }

    func testTheClipboardIsTheUnnamedRegister() {
        let memory = MacVimMemory()
        var clipboard = MacVimRegister(text: "OUT", isLinewise: false)
        memory.clipboard = { clipboard }
        memory.setClipboard = { clipboard = $0 }
        let buffer = TestBuffer(marked: "|ab")
        let engine = MacVimEngine(buffer: buffer, memory: memory)
        press("P", engine, buffer)
        XCTAssertEqual(buffer.vimString, "OUTab")
        press("$yl", engine, buffer)
        XCTAssertEqual(clipboard.text, "b")
    }

    func testASelectionMadeWithThePointerIsVisual() {
        let buffer = TestBuffer(marked: "|abcdef")
        let engine = MacVimEngine(buffer: buffer, memory: MacVimMemory())
        buffer.vimSelection = NSRange(location: 1, length: 3)
        press("d", engine, buffer)
        XCTAssertEqual(buffer.marked, "a|ef")
    }
}
