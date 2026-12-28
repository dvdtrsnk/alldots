import DesignSystem
import SwiftUI

/// The mark of a task: a thin ring that a click fills. A quick second click says that the task will not be done, which
/// shows as a cross. A task not done on its day has a dashed orange ring.
struct TaskMark: View {

    // MARK: - Status
    enum Status: Equatable {

        case open, missed, done, skipped

        init(done: Bool, skipped: Bool, missed: Bool = false) {
            if skipped {
                self = .skipped
            } else if done {
                self = .done
            } else {
                self = missed ? .missed : .open
            }
        }

        var isClosed: Bool { self == .done || self == .skipped }
    }

    // MARK: - Dependencies
    let status: Status
    /// The colour of a closed task's mark: its project's.
    let tint: Color
    var size: CGFloat = 17
    let label: Text
    let identifier: String
    let toggle: () -> Void
    /// Nil where a task cannot be skipped; a quick second click then does nothing.
    let skip: (() -> Void)?
    /// A ring of a task the person only reads: it shows the state and takes no click.
    var isReadOnly = false

    // MARK: - State
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion
    @State private var isHovering = false
    /// Counts the times the task was closed here, each of which plays the burst once.
    @State private var closings = 0

    private var offersSkip: Bool { skip != nil && !status.isClosed }

    // MARK: - Body
    var body: some View {
        if isReadOnly {
            picture
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(label)
                .accessibilityValue(Text(status.isClosed ? "tasks.mark.done" : "tasks.mark.open", bundle: .module))
                .accessibilityIdentifier(identifier)
        } else {
            button
        }
    }
}

// MARK: - Subviews
private extension TaskMark {

    var picture: some View {
        mark
            .frame(width: size, height: size)
            .background { TaskMarkBurst(tint: tint, trigger: closings) }
            .padding(4)
    }

    var button: some View {
        TaskMarkButton(onToggle: pressed, onSkip: { skip?() }, mark: {
            picture
        })
        .onHover { isHovering = $0 }
        .animation(reduceMotion ? nil : .spring(duration: 0.24, bounce: 0.45), value: status)
        .animation(.easeOut(duration: 0.1), value: isHovering)
        .help(offersSkip ? Text("tasks.mark.help \(label)", bundle: .module) : label)
        .accessibilityLabel(label)
        .accessibilityAddTraits(status.isClosed ? .isSelected : [])
        .accessibilityIdentifier(identifier)
    }

    var mark: some View {
        ZStack {
            if isHovering, !status.isClosed { Circle().fill(tint.opacity(0.12)) }
            Circle().strokeBorder(ringColor, style: ringStyle)
            Circle()
                .fill(tint)
                .padding(size * 0.2)
                .scaleEffect(status == .done ? 1 : 0.1)
                .opacity(status == .done ? 1 : 0)
            Image(systemName: "xmark")
                .font(.system(size: size * 0.48, weight: .semibold))
                .foregroundStyle(tint)
                .scaleEffect(status == .skipped ? 1 : 0.1)
                .opacity(status == .skipped ? 1 : 0)
        }
    }

    var ringColor: Color {
        switch status {
        case .done, .skipped: tint
        case .missed: .orange
        case .open: isHovering ? tint : .secondary.opacity(0.75)
        }
    }

    var ringStyle: StrokeStyle {
        StrokeStyle(lineWidth: 1.25, dash: status == .missed ? [2.5, 2.5] : [])
    }

    func pressed() {
        if !status.isClosed, !reduceMotion { closings += 1 }
        toggle()
    }
}

/// A ring that spreads from the mark and fades as a task is finished.
private struct TaskMarkBurst: View {

    // MARK: - Dependencies
    let tint: Color
    let trigger: Int

    // MARK: - Body
    var body: some View {
        Circle()
            .stroke(tint, lineWidth: 1.5)
            .keyframeAnimator(initialValue: Spread(), trigger: trigger) { ring, spread in
                ring.scaleEffect(spread.scale).opacity(spread.opacity)
            } keyframes: { _ in
                KeyframeTrack(\.scale) {
                    LinearKeyframe(1, duration: 0.01)
                    CubicKeyframe(1.9, duration: 0.32)
                }
                KeyframeTrack(\.opacity) {
                    LinearKeyframe(0.55, duration: 0.01)
                    CubicKeyframe(0, duration: 0.32)
                }
            }
            .accessibilityHidden(true)
    }

    private struct Spread {

        var scale: CGFloat = 1
        var opacity: Double = 0
    }
}
