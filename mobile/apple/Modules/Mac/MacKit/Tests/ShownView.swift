import AppKit
import SwiftUI
import XCTest

/// A view in a window without a title bar, for tests that measure or click it.
@MainActor
final class ShownView {

    // MARK: - Properties
    let host: NSHostingView<AnyView>
    private let window: NSWindow

    // MARK: - Init
    init(_ view: some View, size: CGSize, insets: NSEdgeInsets = NSEdgeInsets()) {
        host = NSHostingView(rootView: AnyView(view))
        host.sizingOptions = []
        host.additionalSafeAreaInsets = insets
        window = NSWindow(
            contentRect: NSRect(origin: .zero, size: size), styleMask: .borderless, backing: .buffered, defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.orderFrontRegardless()
    }

    // MARK: - Methods
    /// The scroll view the content is in, once SwiftUI has made it.
    func scrollView() async throws -> NSScrollView {
        await until { Self.first(NSScrollView.self, in: self.host) != nil }
        host.layoutSubtreeIfNeeded()
        return try XCTUnwrap(Self.first(NSScrollView.self, in: host))
    }

    var textField: NSTextField? { Self.first(NSTextField.self, in: host) }

    /// Clicks at `point`, measured from the top leading corner.
    func click(_ point: CGPoint) async throws {
        let location = NSPoint(x: point.x, y: host.frame.height - point.y)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            window.sendEvent(try XCTUnwrap(NSEvent.mouseEvent(
                with: type, location: location, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1
            )))
            try await Task.sleep(for: .milliseconds(50))
        }
    }

    var isTyping: Bool { window.firstResponder is NSText }

    func until(_ condition: () -> Bool) async {
        for _ in 0..<300 where !condition() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    func close() {
        window.contentView = nil
        window.close()
    }

    private static func first<Found: NSView>(_ type: Found.Type, in view: NSView) -> Found? {
        if let found = view as? Found { return found }
        return view.subviews.lazy.compactMap { first(type, in: $0) }.first
    }
}
