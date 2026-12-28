import AppKit

/// A menu item that runs a closure, enabled while it is available.
public final class MacActionMenuItem: NSMenuItem, NSMenuItemValidation {

    // MARK: - Properties
    public var isAvailable = true
    private let run: @MainActor () -> Void

    // MARK: - Init
    public init(title: String, action: @escaping @MainActor () -> Void) {
        run = action
        super.init(title: title, action: #selector(runAction), keyEquivalent: "")
        target = self
    }

    @available(*, unavailable)
    required init(coder: NSCoder) { fatalError("A menu item of the app is made in code") }

    // MARK: - NSMenuItemValidation
    public func validateMenuItem(_ item: NSMenuItem) -> Bool { isAvailable }

    // MARK: - Action
    @objc
    private func runAction() {
        let run = run
        MainActor.assumeIsolated { run() }
    }
}
