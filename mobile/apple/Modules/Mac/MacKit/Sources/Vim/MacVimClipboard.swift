import AppKit

/// The system's clipboard as the unnamed register.
@MainActor
enum MacVimClipboard {

    private static let linewiseType = NSPasteboard.PasteboardType("cz.alldots.vim-linewise")

    static func write(_ register: MacVimRegister) {
        let pasteboard = NSPasteboard.general
        pasteboard.clearContents()
        pasteboard.setString(register.text, forType: .string)
        for (type, data) in register.forms where type != NSPasteboard.PasteboardType.string.rawValue {
            pasteboard.setData(data, forType: NSPasteboard.PasteboardType(type))
        }
        if register.isLinewise { pasteboard.setData(Data([1]), forType: linewiseType) }
    }

    static func read(remembering memory: MacVimMemory?) -> MacVimRegister? {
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
