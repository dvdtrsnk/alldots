import DesignSystem
import SwiftUI

/// The round box in front of a task, as the system Calendar draws a reminder: an empty ring while the task is open, a
/// ring around a dot when it is done, and a ring around a cross when the person decided not to do it. A tap shows the
/// new mark at once, with a light tap of the hand, ahead of the answer of the server. With `onSkip`, a quick second
/// tap on the box skips the task.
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

    // MARK: - State
    /// The mark a tap just asked for, shown until the item comes back from the server with it, or for a few seconds.
    @State private var asked: Mark?

    // MARK: - Body
    var body: some View {
        Group {
            if let onSkip {
                TaskMarkButton(
                    enabled: enabled,
                    onToggle: tapped,
                    onSkip: {
                        ask(.skipped)
                        onSkip()
                    },
                    mark: { mark }
                )
            } else {
                Button(action: tapped) { mark }.buttonStyle(.plain).disabled(!enabled)
            }
        }
        .padding(-6)
        .sensoryFeedback(.impact(weight: .light), trigger: asked) { _, new in new != nil }
        .onChange(of: shown) { asked = nil }
        .task(id: asked) {
            guard asked != nil else { return }
            try? await Task.sleep(for: .seconds(4))
            asked = nil
        }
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

    enum Mark: Equatable {
        case open
        case done
        case skipped
    }

    /// The mark the item has, as the server last gave it.
    var shown: Mark { skipped ? .skipped : done ? .done : .open }

    /// Done, or one the person decided not to do: a task that is no longer open.
    var closed: Bool { done || skipped }

    func tapped() {
        ask((asked ?? shown) == .open ? .done : .open)
        toggle()
    }

    func ask(_ next: Mark) {
        withAnimation(.snappy(duration: 0.22)) { asked = next }
    }

    var mark: some View {
        let drawn = asked ?? shown
        return ZStack {
            Circle().strokeBorder(drawn == .open ? tint : tint.opacity(0.9), lineWidth: max(size / 12, 1.5))
            switch drawn {
            case .open:
                EmptyView()
            case .done:
                Circle().fill(tint).padding(size * 0.22).transition(.scale(scale: 0.2).combined(with: .opacity))
            case .skipped:
                Image(systemName: "xmark")
                    .font(.system(size: size * 0.45, weight: .bold))
                    .foregroundStyle(tint)
                    .transition(.scale(scale: 0.2).combined(with: .opacity))
            }
        }
        .frame(width: size, height: size)
        .padding(6)
        .contentShape(Rectangle())
    }
}
