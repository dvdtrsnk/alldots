import SwiftUI
import XCTest

/// A window of the test host that shows one view, as `WindowGroup` shows one `AppScene` per window, and tells what
/// the window shows of its navigation. Only the window type and the way to read its navigation differ between the
/// platforms.
@MainActor
final class SceneWindow {

    // MARK: - Properties
    #if os(macOS)
        private var window: NSWindow?
    #else
        private let windowScene: UIWindowScene
        private var window: UIWindow?
    #endif

    // MARK: - Init
    /// The window is closed when `test` ends, whatever its outcome, so a test that fails before it closes the window
    /// itself leaves none behind for the next ones.
    init(closedAfter test: XCTestCase) throws {
        #if !os(macOS)
            windowScene = try XCTUnwrap(
                UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first,
                "The test host must have a window scene"
            )
        #endif
        test.addTeardownBlock { @MainActor [self] in close() }
    }

    // MARK: - Methods
    /// Shows `content` and returns after it appeared and its appearance tasks, such as NavigatorUI registering the
    /// destination provider, had time to run.
    func show(_ content: some View) async throws {
        let appearance = Appearance()
        let root = content.onAppear { appearance.appeared = true }
        #if os(macOS)
            let window = NSWindow(
                contentRect: NSRect(x: 0, y: 0, width: 480, height: 640),
                styleMask: [.titled, .closable],
                backing: .buffered,
                defer: false
            )
            window.isReleasedWhenClosed = false
            let controller = NSHostingController(rootView: root)
            // The window keeps its size; sized to the content, a tab view collapses it to no width.
            controller.sizingOptions = []
            window.contentViewController = controller
            window.setContentSize(NSSize(width: 480, height: 640))
            window.makeKeyAndOrderFront(nil)
        #else
            let window = UIWindow(windowScene: windowScene)
            window.rootViewController = UIHostingController(rootView: root)
            window.makeKeyAndVisible()
        #endif
        self.window = window
        let deadline = ContinuousClock.now + .seconds(5)
        while !appearance.appeared, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(appearance.appeared, "The scene must appear")
        try await Task.sleep(for: .milliseconds(300))
    }

    /// Closes the window and drops its view, as closing a window or discarding a scene does. SwiftUI tells the views
    /// they disappeared a little later, so the run loop runs here: what they do on disappearing, such as the sleep
    /// sheet writing its triggers to the device's store, is over before the next test starts.
    func close() {
        #if os(macOS)
            window?.contentViewController = nil
            window?.close()
        #else
            window?.isHidden = true
            window?.rootViewController = nil
        #endif
        window = nil
        RunLoop.main.run(until: Date().addingTimeInterval(0.2))
    }
}

// MARK: - Undo
extension SceneWindow {

    /// The window's own undo manager.
    var undoManager: UndoManager? { window?.undoManager }
}

// MARK: - Navigation
extension SceneWindow {

    /// The navigation title of the top screen of the selected tab's stack: the window's title on macOS, the title of
    /// the selected tab's navigation controller's top view controller on iOS.
    var stackTitle: String? {
        #if os(macOS)
            window?.title
        #else
            selectedTabStack?.topViewController?.navigationItem.title
        #endif
    }

    /// Whether the window presents a sheet.
    var presentsSheet: Bool {
        #if os(macOS)
            window?.attachedSheet != nil
        #else
            window?.rootViewController?.presentedViewController != nil
        #endif
    }

    #if os(iOS)
        /// The navigation title of the top screen of the presented sheet's own stack. A macOS sheet window shows no
        /// title, so only iOS can tell which screen the sheet shows.
        var sheetTitle: String? {
            var presented = window?.rootViewController?.presentedViewController
            while let next = presented?.presentedViewController { presented = next }
            return presented.flatMap(Self.firstNavigationController)?.topViewController?.navigationItem.title
        }

        /// How light the window's picture is on average, from 0 (black) to 1 (white).
        func brightness() throws -> Double {
            let window = try XCTUnwrap(window, "The window must be shown")
            let picture = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            let context = try XCTUnwrap(CGContext(
                data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 1,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
            ))
            try context.draw(XCTUnwrap(picture.cgImage), in: CGRect(x: 0, y: 0, width: 1, height: 1))
            let average = try XCTUnwrap(context.data).load(as: UInt8.self)
            return Double(average) / 255
        }

        /// The place of the selected tab in the tab bar.
        var selectedTabIndex: Int? {
            window?.rootViewController.flatMap(Self.firstTabBarController)?.selectedIndex
        }

        /// Presses the button the tab bar draws apart from the others for its prominent tab, as VoiceOver does.
        func pressProminentTab() throws {
            let tabs = try XCTUnwrap(window?.rootViewController.flatMap(Self.firstTabBarController))
            let button = Self.controls(in: tabs.tabBar)
                .max { $0.convert($0.bounds, to: nil).midX < $1.convert($1.bounds, to: nil).midX }
            try XCTUnwrap(button, "The tab bar must show its buttons").sendActions(for: .touchUpInside)
        }

        private static func controls(in view: UIView) -> [UIControl] {
            (view as? UIControl).map { [$0] } ?? view.subviews.flatMap(controls)
        }

        /// The navigation controller of the selected tab; SwiftUI builds a tab view and its stacks from UIKit
        /// controllers on iOS.
        private var selectedTabStack: UINavigationController? {
            guard let tabs = window?.rootViewController.flatMap(Self.firstTabBarController) else { return nil }
            return tabs.selectedViewController.flatMap(Self.firstNavigationController)
        }

        private static func firstTabBarController(in controller: UIViewController) -> UITabBarController? {
            if let tabs = controller as? UITabBarController { return tabs }
            return controller.children.lazy.compactMap(firstTabBarController).first
        }

        private static func firstNavigationController(in controller: UIViewController) -> UINavigationController? {
            if let stack = controller as? UINavigationController { return stack }
            return controller.children.lazy.compactMap(firstNavigationController).first
        }
    #endif

    #if os(macOS)
        /// Clicks the row `row` of the window's list at its vertical middle, `fraction` of the row's width from its
        /// leading edge, as a pointer click of the user does.
        func clickRow(_ row: Int, atFraction fraction: CGFloat) throws {
            let window = try XCTUnwrap(window, "The window must be shown")
            let list = try XCTUnwrap(window.contentView.flatMap(Self.firstTable), "The window must show a list")
            let bounds = list.rect(ofRow: row)
            let point = list.convert(NSPoint(x: bounds.minX + bounds.width * fraction, y: bounds.midY), to: nil)
            for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
                let event = try XCTUnwrap(NSEvent.mouseEvent(
                    with: type,
                    location: point,
                    modifierFlags: [],
                    timestamp: ProcessInfo.processInfo.systemUptime,
                    windowNumber: window.windowNumber,
                    context: nil,
                    eventNumber: 0,
                    clickCount: 1,
                    pressure: 1
                ))
                window.sendEvent(event)
            }
        }

        /// The number of rows of the window's list, or nil when it shows none.
        var listRowCount: Int? {
            window?.contentView.flatMap(Self.firstTable)?.numberOfRows
        }

        private static func firstTable(in view: NSView) -> NSTableView? {
            if let table = view as? NSTableView { return table }
            return view.subviews.lazy.compactMap(firstTable).first
        }
    #endif
}

#if os(macOS)
    // MARK: - Accessibility
    extension SceneWindow {

        /// The accessibility identifiers of what the window shows, with what a sheet it presents shows too. Only macOS
        /// answers: iOS builds the accessibility tree of a SwiftUI view for an assistive client only, so a test finds
        /// nothing there.
        var accessibilityIdentifiers: Set<String> {
            Set(accessibilityElements().keys)
        }

        /// Presses the element with `identifier`; false when the window shows none.
        @discardableResult
        func press(_ identifier: String) -> Bool {
            let element = accessibilityElements()[identifier] as? any NSAccessibilityProtocol
            guard let element else { return false }
            return element.accessibilityPerformPress()
        }

        private func accessibilityElements() -> [String: NSObject] {
            var found: [String: NSObject] = [:]
            for root in [window?.contentView, window?.attachedSheet?.contentView].compactMap({ $0 }) {
                Self.collect(root, into: &found, depth: 0)
            }
            return found
        }

        private static func collect(_ object: NSObject, into found: inout [String: NSObject], depth: Int) {
            guard depth < 60 else { return }
            let element = object as? any NSAccessibilityProtocol
            if let identifier = element?.accessibilityIdentifier(), !identifier.isEmpty, found[identifier] == nil {
                found[identifier] = object
            }
            let children = (element?.accessibilityChildren() ?? []).compactMap { $0 as? NSObject }
            for child in children + ((object as? NSView)?.subviews ?? []) {
                collect(child, into: &found, depth: depth + 1)
            }
        }
    }
#endif

#if !os(macOS)
    extension SceneWindow {
        /// The text field of the window whose text is `text`, however deep it lies.
        func textField(reading text: String) -> UITextField? {
            var views: [UIView] = window.map { [$0] } ?? []
            while let view = views.popLast() {
                if let field = view as? UITextField, field.text == text { return field }
                views += view.subviews
            }
            return nil
        }
    }
#endif

/// Whether the shown view appeared.
@MainActor
private final class Appearance {

    // MARK: - Properties
    var appeared = false
}
