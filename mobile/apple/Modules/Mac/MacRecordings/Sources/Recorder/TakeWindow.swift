import AppKit
import MacKit
import SwiftUI

/// The small window that floats over every app while a recording runs and no page in front shows it: during a call in
/// another app, or after its tab was closed. It never takes the keyboard from the app the person works in.
@MainActor
final class TakeWindow {

    // MARK: - Properties
    private let center: TakeCenter
    private var panel: NSPanel?
    private static let margin: CGFloat = 16

    // MARK: - Init
    init(center: TakeCenter) {
        self.center = center
    }

    // MARK: - Methods
    func show(_ isShown: Bool) {
        guard isShown else {
            panel?.orderOut(nil)
            return
        }
        let panel = panel ?? make()
        self.panel = panel
        if !panel.isVisible { panel.orderFrontRegardless() }
    }

    // MARK: - Private
    private func make() -> NSPanel {
        let panel = NSPanel(
            contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false
        )
        panel.level = .floating
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.isMovableByWindowBackground = true
        panel.hidesOnDeactivate = false
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.isReleasedWhenClosed = false
        let content = NSHostingView(rootView: FloatingTake(center: center))
        panel.contentView = content
        let size = content.fittingSize
        // The lower corner, because the notifications of the system cover the upper one.
        let screen = NSApp.mainWindow?.screen ?? NSScreen.main
        let area = screen?.visibleFrame ?? .zero
        panel.setFrame(
            NSRect(
                x: area.maxX - size.width - Self.margin, y: area.minY + Self.margin,
                width: size.width, height: size.height
            ),
            display: false
        )
        return panel
    }
}

/// The recording in the floating window.
private struct FloatingTake: View {

    @ObservedObject var center: TakeCenter

    var body: some View {
        VStack {
            if let take = center.take {
                TakeBar(take: take, style: .floating) { open(take.purpose) }
            }
        }
        .frame(width: 400, height: 64)
    }

    private func open(_ purpose: TakePurpose) {
        NSApp.activate()
        if center.navigator.isConnected {
            center.navigator.open(purpose.eventId.map { .meeting(eventId: $0) } ?? .recordings)
        } else {
            // The window it was started in is closed; opening the app again brings one back.
            NSWorkspace.shared.open(Bundle.main.bundleURL)
        }
    }
}
