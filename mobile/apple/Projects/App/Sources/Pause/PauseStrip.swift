import DesignSystem
import SwiftUI

/// The strip of a pause: one full-width line that says where the person is going on to, "Continue to Instagram". It
/// has no frame, border or rounded corners; its background is the banner's glass with the loader over it, a fill in
/// the app's accent that grows from the leading edge, with no inset, as the wait runs, and the line is drawn once over
/// the unfilled part and once, in the colour for the accent, over the filled part, so it reads on both. With skipping
/// allowed the line can be tapped during the wait, otherwise it is disabled until the wait is over; when the wait is
/// over it swells once and is enabled. A small close button ends the pause as one the person stayed through; there is
/// no button that asks the person to say no. For an app nothing can open the line is disabled during the wait and then
/// reads Done, which closes the strip. When nothing is above the strip the loader reaches under the status bar while
/// the line stays below it; under a sync banner there is no safe area to reach into.
struct PauseStrip: View {

    // MARK: - Dependencies
    let appName: String
    /// How the app is opened: by a link, by the next action of the person's own Shortcut, or not at all.
    let opening: AppPausePresenter.Opening
    let timer: PauseTimer
    let phase: PauseTimer.Phase
    /// Whether the person can go on to the app before the wait is over.
    let allowSkip: Bool
    let open: () -> Void
    let close: () -> Void

    // MARK: - State
    @State private var swell = 0.0
    @State private var settling: Task<Void, Never>?
    @Environment(\.accessibilityReduceMotion)
    private var reduceMotion

    // MARK: - Body
    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 20, paused: phase == .ready)) { context in
            let fraction = phase == .ready ? 1 : timer.progress(at: context.date)
            controls(remaining: timer.remaining(at: context.date))
                .background(alignment: .leading) { loader(fraction: fraction).ignoresSafeArea(edges: .top) }
                .overlay {
                    content(Palette.onAccent)
                        .mask(alignment: .leading) { filled(fraction: fraction) }
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
        }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: isEnabled)
        .sensoryFeedback(.success, trigger: phase == .ready) { _, ready in ready }
        .onChange(of: phase == .ready) { _, ready in
            if ready { swellOnce() }
        }
        .onDisappear { settling?.cancel() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AppIdentifiers.pauseChip)
    }
}

// MARK: - Line
extension PauseStrip {

    /// What the line of the strip lets the person do.
    struct Line: Equatable {

        let opening: AppPausePresenter.Opening
        let phase: PauseTimer.Phase
        let allowSkip: Bool

        /// Whether the line can be tapped: a finished wait always, a running one when skipping is allowed and the app
        /// can be opened.
        var isEnabled: Bool {
            phase == .ready || (allowSkip && opening != .nothing)
        }

        /// Whether the line reads Done and closes the strip, which is the end of the wait for an app nothing opens.
        var isDone: Bool {
            phase == .ready && opening == .nothing
        }
    }
}

// MARK: - Subviews
private extension PauseStrip {

    /// The colours of the line and of the close button on the unfilled part and on the filled part.
    struct Palette {

        let line: Color
        let disabledLine: Color
        let close: Color

        static let onSurface = Palette(line: .primary, disabledLine: Theme.Colors.secondaryText, close: .secondary)
        static let onAccent = Palette(line: .white, disabledLine: .white.opacity(0.75), close: .white.opacity(0.85))
    }

    var line: Line {
        Line(opening: opening, phase: phase, allowSkip: allowSkip)
    }

    var isEnabled: Bool { line.isEnabled }

    var isDone: Bool { line.isDone }

    var label: Text {
        if isDone { return Text("pause.chip.done") }
        if opening == .nextAction { return Text("pause.chip.continue") }
        return Text("pause.chip.continueTo \(appName)")
    }

    /// The line and the close button, the same in both layers so the copy over the fill lies exactly over the other.
    func content(_ palette: Palette) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            styled(label, palette)
            closeImage(palette)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small / 2)
    }

    func styled(_ text: Text, _ palette: Palette) -> some View {
        text
            .font(.footnote.weight(.semibold))
            .foregroundStyle(isEnabled ? palette.line : palette.disabledLine)
            .lineLimit(1)
            .scaleEffect(1 + 0.12 * swell)
            .frame(maxWidth: .infinity)
            .padding(.leading, Theme.Spacing.medium)
    }

    func closeImage(_ palette: Palette) -> some View {
        Image(systemName: "xmark")
            .font(.caption2.weight(.bold))
            .foregroundStyle(palette.close)
            .frame(width: Theme.Spacing.medium)
    }

    /// The layer the person touches: the line goes on (or closes), the close button ends the pause.
    func controls(remaining: Int) -> some View {
        HStack(spacing: Theme.Spacing.small) {
            Button(action: isDone ? close : open) {
                styled(label, .onSurface).contentShape(.rect)
            }
            .buttonStyle(StripButtonStyle())
            .disabled(!isEnabled)
            .accessibilityValue(
                phase == .counting ? Text("pause.chip.secondsLeft \(remaining)") : Text("pause.chip.ready")
            )
            .accessibilityIdentifier(isDone ? AppIdentifiers.pauseDone : AppIdentifiers.pauseOpen)
            Button(action: close) {
                closeImage(.onSurface).contentShape(.rect)
            }
            .buttonStyle(StripButtonStyle())
            .accessibilityLabel(Text("pause.chip.close"))
            .accessibilityIdentifier(AppIdentifiers.pauseClose)
        }
        .padding(.horizontal, Theme.Spacing.medium)
        .padding(.vertical, Theme.Spacing.small / 2)
    }

    func loader(fraction: Double) -> some View {
        filled(fraction: fraction).foregroundStyle(Theme.Colors.appAccent)
    }

    /// The part of the strip the wait has filled.
    func filled(fraction: Double) -> some View {
        GeometryReader { geometry in
            Rectangle().frame(width: geometry.size.width * min(1, max(0, fraction)), height: geometry.size.height)
        }
    }

    func swellOnce() {
        guard !reduceMotion else { return }
        withAnimation(.spring(response: 0.25, dampingFraction: 0.4)) { swell = 1 }
        settling?.cancel()
        settling = Task {
            try? await Task.sleep(for: .milliseconds(160))
            guard !Task.isCancelled else { return }
            withAnimation(.spring(response: 0.4, dampingFraction: 0.6)) { swell = 0 }
        }
    }
}

/// A button that shows its label as drawn, dimmed only while pressed: the strip colours a disabled line itself, in both
/// layers, so the system's own dimming of a disabled button would show the two layers in different colours.
private struct StripButtonStyle: ButtonStyle {

    func makeBody(configuration: Configuration) -> some View {
        configuration.label.opacity(configuration.isPressed ? Theme.Opacity.pressed : 1)
    }
}

// MARK: - Preview
private struct PreviewStates: View {

    let opening: AppPausePresenter.Opening
    let elapsed: TimeInterval
    let phase: PauseTimer.Phase
    let allowSkip: Bool

    var body: some View {
        VStack(spacing: 0) {
            ForEach([ColorScheme.light, .dark], id: \.self) { scheme in
                PauseStrip(
                    appName: "Instagram",
                    opening: opening,
                    timer: PauseTimer(startedAt: .now.addingTimeInterval(-elapsed), duration: 15),
                    phase: phase,
                    allowSkip: allowSkip,
                    open: {},
                    close: {}
                )
                .padding()
                .background(Theme.Colors.groupedBackground)
                .environment(\.colorScheme, scheme)
            }
        }
    }
}

#Preview("Counting, skip allowed") {
    PreviewStates(opening: .links([URL(fileURLWithPath: "/")]), elapsed: 6, phase: .counting, allowSkip: true)
}

#Preview("Counting, skip not allowed") {
    PreviewStates(opening: .links([URL(fileURLWithPath: "/")]), elapsed: 6, phase: .counting, allowSkip: false)
}

#Preview("Ready") {
    PreviewStates(opening: .links([URL(fileURLWithPath: "/")]), elapsed: 20, phase: .ready, allowSkip: false)
}

#Preview("Ready, nothing to open") {
    PreviewStates(opening: .nothing, elapsed: 20, phase: .ready, allowSkip: true)
}
