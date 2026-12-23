import AppKit

/// A drawn item, day or button of the calendar as VoiceOver and the accessibility inspectors see it: the views draw
/// their content in one go, so what can be pressed in it is described by these.
final class CalendarElement: NSAccessibilityElement {

    // MARK: - Properties
    private let press: @MainActor () -> Void
    /// The frame is given on the screen when it is asked for, because the views move while they scroll.
    private let place: @MainActor () -> CGRect

    // MARK: - Init
    @MainActor
    init(
        _ identifier: String,
        label: String,
        value: String? = nil,
        frame: CGRect,
        in parent: NSView,
        press: @escaping @MainActor () -> Void
    ) {
        self.press = press
        place = { [weak parent] in
            guard let parent, let window = parent.window else { return .zero }
            return window.convertToScreen(parent.convert(frame, to: nil))
        }
        super.init()
        setAccessibilityRole(.button)
        setAccessibilityEnabled(true)
        setAccessibilityIdentifier(identifier)
        setAccessibilityLabel(label)
        setAccessibilityValue(value)
        setAccessibilityParent(parent)
    }

    // MARK: - NSAccessibilityElement
    override func accessibilityFrame() -> NSRect {
        let place = place
        return MainActor.assumeIsolated { place() }
    }

    override func accessibilityPerformPress() -> Bool {
        let press = press
        MainActor.assumeIsolated { press() }
        return true
    }
}
