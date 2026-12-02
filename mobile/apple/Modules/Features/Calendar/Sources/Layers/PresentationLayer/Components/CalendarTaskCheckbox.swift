import DesignSystem
import SwiftUI

/// The round box in front of a task: empty while the task is open, filled with a check when it is done and with a
/// cross when the person decided not to do it. With `onSkip`, a quick second tap on the box skips the task.
struct CalendarTaskCheckbox: View {

    // MARK: - Dependencies
    let done: Bool
    var skipped = false
    let tint: Color
    let size: CGFloat
    let enabled: Bool
    let label: String
    var onSkip: (() -> Void)?
    let toggle: () -> Void

    // MARK: - Body
    var body: some View {
        Group {
            if let onSkip {
                TaskMarkButton(enabled: enabled, onToggle: toggle, onSkip: onSkip) { mark }
            } else {
                Button(action: toggle) { mark }.buttonStyle(.plain).disabled(!enabled)
            }
        }
        .padding(-6)
        .accessibilityLabel(label)
        .accessibilityAddTraits(closed ? .isSelected : [])
        .accessibilityActions {
            if let onSkip, enabled, !skipped {
                Button(action: onSkip) { Text("calendar.toggle.skip", bundle: .module) }
            }
        }
    }
}

// MARK: - Subviews
private extension CalendarTaskCheckbox {

    /// Done, or one the person decided not to do: a task that is no longer open.
    var closed: Bool { done || skipped }

    var mark: some View {
        ZStack {
            Circle().strokeBorder(tint, lineWidth: 1.5).background(Circle().fill(closed ? tint : .clear))
            if closed {
                Image(systemName: skipped ? "xmark" : "checkmark")
                    .font(.system(size: size * 0.55, weight: .heavy))
                    .foregroundStyle(.white)
            }
        }
        .frame(width: size, height: size)
        .padding(6)
        .contentShape(Rectangle())
    }
}
