import AppKit

/// What the person dropped, pasted or picked to attach, before it is read.
enum MailFileSource: Equatable, Sendable {

    case files([URL])
    /// A picture without a file, such as a screenshot, as it lies on the pasteboard.
    case picture(Data, isPNG: Bool)
    /// Something to attach that cannot even be looked for.
    case unreadable

    // MARK: - Init
    /// The files on `pasteboard`, or the picture on it; nil when it holds neither. A pasteboard may change at once, so
    /// what it holds is taken from it here and read later.
    @MainActor
    init?(_ pasteboard: NSPasteboard) {
        let urls = Self.fileURLs(pasteboard)
        if !urls.isEmpty {
            self = .files(urls)
            return
        }
        guard Self.holdsOnlyAnImage(pasteboard) else { return nil }
        if let png = pasteboard.data(forType: .png) {
            self = .picture(png, isPNG: true)
        } else if let tiff = pasteboard.data(forType: .tiff) {
            self = .picture(tiff, isPNG: false)
        } else {
            self = .unreadable
        }
    }

    // MARK: - Pasteboard
    /// Whether `pasteboard` holds something to attach, without taking it.
    @MainActor
    static func isOn(_ pasteboard: NSPasteboard) -> Bool {
        !fileURLs(pasteboard).isEmpty || holdsOnlyAnImage(pasteboard)
    }

    @MainActor
    private static func fileURLs(_ pasteboard: NSPasteboard) -> [URL] {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        return pasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL] ?? []
    }

    @MainActor
    private static func holdsOnlyAnImage(_ pasteboard: NSPasteboard) -> Bool {
        pasteboard.availableType(from: [.png, .tiff]) != nil && pasteboard.availableType(from: [.string]) == nil
    }
}
