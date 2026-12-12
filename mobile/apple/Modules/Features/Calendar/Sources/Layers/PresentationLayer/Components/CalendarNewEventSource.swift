#if os(iOS)
import SwiftUI

/// A finger resting on an empty place of the day, read by a long-press recognizer on the view that holds the day, as
/// the system Calendar reads it to hold a new event there: SwiftUI's long press tells neither where it began nor where
/// the finger goes afterwards. While it holds, the day does not scroll under the finger. Places are global.
struct CalendarNewEventSource: UIViewRepresentable {

    // MARK: - Dependencies
    /// Whether a long press at a place may hold a new event: an empty place of the shown day.
    let canBegin: (CGPoint) -> Bool
    /// Where the finger holding the new event is, from the moment the press is long enough.
    let onHold: (CGPoint) -> Void
    /// The finger lifted (`true`) or the system took the touch away (`false`).
    let onRelease: (Bool) -> Void

    // MARK: - UIViewRepresentable
    func makeCoordinator() -> Coordinator { Coordinator(source: self) }

    func makeUIView(context: Context) -> CalendarHostAttachment {
        let recognizer = UILongPressGestureRecognizer(
            target: context.coordinator,
            action: #selector(Coordinator.pressed(_:))
        )
        recognizer.minimumPressDuration = 0.5
        recognizer.delegate = context.coordinator
        recognizer.cancelsTouchesInView = false
        return CalendarHostAttachment { host in
            host.addGestureRecognizer(recognizer)
            return { host.removeGestureRecognizer(recognizer) }
        }
    }

    func updateUIView(_ view: CalendarHostAttachment, context: Context) {
        context.coordinator.source = self
    }

    // MARK: - Coordinator
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {

        var source: CalendarNewEventSource

        init(source: CalendarNewEventSource) {
            self.source = source
        }

        /// The scrolls the press waits beside; once it holds, they let go of the finger so the day stays still.
        private var scrolls: [UIPanGestureRecognizer] = []

        @objc
        func pressed(_ recognizer: UILongPressGestureRecognizer) {
            switch recognizer.state {
            case .began:
                for scroll in scrolls where scroll.isEnabled {
                    scroll.isEnabled = false
                    scroll.isEnabled = true
                }
                source.onHold(recognizer.location(in: nil))
            case .changed: source.onHold(recognizer.location(in: nil))
            case .ended: source.onRelease(true)
            default: source.onRelease(false)
            }
        }

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            source.canBegin(gestureRecognizer.location(in: nil))
        }

        /// The day scrolls and its items react as before until the press is long enough.
        func gestureRecognizer(
            _ gestureRecognizer: UIGestureRecognizer,
            shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
        ) -> Bool {
            if let pan = otherGestureRecognizer as? UIPanGestureRecognizer, pan.view is UIScrollView,
                !scrolls.contains(pan) {
                scrolls.append(pan)
            }
            return true
        }
    }
}
#endif
