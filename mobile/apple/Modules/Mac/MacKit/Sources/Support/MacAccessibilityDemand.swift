import AppKit

/// SwiftUI builds what it tells accessibility only once an assistive app asks the app for it. Parts of the app that
/// read it ask the same way, through this one owner, so that none takes the request back from under another.
@MainActor
public final class MacAccessibilityDemand {

    public static let shared = MacAccessibilityDemand(read: isAsked, write: ask)

    // MARK: - Properties
    private let read: @MainActor () -> Bool
    private let write: @MainActor (Bool) -> Void
    private var users: Set<UUID> = []
    /// Whether somebody else had asked before the first user, whose request then stays.
    private var wasAsked = false

    // MARK: - Init
    init(read: @escaping @MainActor () -> Bool, write: @escaping @MainActor (Bool) -> Void) {
        self.read = read
        self.write = write
    }

    // MARK: - Methods
    /// Asks for the texts until what it returns is called; calling that again does nothing.
    public func use() -> () -> Void {
        if users.isEmpty {
            wasAsked = read()
            if !wasAsked { write(true) }
        }
        let user = UUID()
        users.insert(user)
        return { [weak self] in self?.release(user) }
    }

    // MARK: - Private
    private func release(_ user: UUID) {
        guard users.remove(user) != nil, users.isEmpty, !wasAsked else { return }
        write(false)
    }

    // AppKit has no replacement for this attribute, so the messages are sent by their names.
    private static let attribute = "AXEnhancedUserInterface" as NSString

    private static func isAsked() -> Bool {
        let app: AnyObject = NSApp
        let read = NSSelectorFromString("accessibilityAttributeValue:")
        guard app.responds(to: read) else { return false }
        return app.perform(read, with: attribute)?.takeUnretainedValue() as? Bool == true
    }

    private static func ask(_ isAsked: Bool) {
        let app: AnyObject = NSApp
        let write = NSSelectorFromString("accessibilitySetValue:forAttribute:")
        guard app.responds(to: write) else { return }
        _ = app.perform(write, with: NSNumber(value: isAsked), with: attribute)
    }
}
