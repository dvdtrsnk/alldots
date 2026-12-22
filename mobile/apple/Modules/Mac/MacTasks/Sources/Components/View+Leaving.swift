import AppKit
import Combine
import SwiftUI

// MARK: - Leaving
extension View {

    /// Runs `finish` when this view goes away and when the app quits, for text that is typed and not sent yet. It
    /// answers whether it sent something; the app then stays a moment longer for the device to take it.
    func onLeaving(_ finish: @escaping @MainActor () -> Bool) -> some View {
        modifier(LeavingModifier(finish: finish))
    }
}

private struct LeavingModifier: ViewModifier {

    let finish: @MainActor () -> Bool
    @StateObject private var quitting = QuitObserver()

    func body(content: Content) -> some View {
        content
            .background { QuitReader(observer: quitting, finish: finish).accessibilityHidden(true) }
            .onDisappear {
                quitting.finish = nil
                _ = finish()
            }
    }
}

/// Keeps the newest `finish` in the observer; SwiftUI updates it with every change of the view.
private struct QuitReader: NSViewRepresentable {

    let observer: QuitObserver
    let finish: @MainActor () -> Bool

    func makeNSView(context: Context) -> NSView { NSView() }

    func updateNSView(_ view: NSView, context: Context) { observer.finish = finish }
}

/// Hears that the app quits. It is told on the spot; an `onReceive` runs its action a turn later, which does not come.
@MainActor
private final class QuitObserver: ObservableObject {

    // MARK: - Properties
    var finish: (@MainActor () -> Bool)?
    private var observation: AnyCancellable?

    // MARK: - Init
    init() {
        observation = NotificationCenter.default.publisher(for: NSApplication.willTerminateNotification)
            .sink { [weak self] _ in MainActor.assumeIsolated { self?.quit() } }
    }

    // MARK: - Private
    private func quit() {
        guard finish?() == true else { return }
        let end = Date(timeIntervalSinceNow: 0.6)
        while Date() < end { RunLoop.current.run(mode: .default, before: Date(timeIntervalSinceNow: 0.02)) }
    }
}
