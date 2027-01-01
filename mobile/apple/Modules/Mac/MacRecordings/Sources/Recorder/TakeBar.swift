import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The recording in hand as a bar: whether it runs, what it is for, its loudness and its clock, with the buttons that
/// pause it, end it and throw it away; then that it is on its way to the server, or what went wrong.
struct TakeBar: View {

    // MARK: - Style
    enum Style {

        /// At the bottom of a page, which scrolls under it.
        case page
        /// In the panel of quick create, which is glass itself.
        case panel
        /// In the window that floats over other apps, with a button that opens its page.
        case floating
    }

    // MARK: - Dependencies
    private let purpose: TakePurpose
    private let style: Style
    private let open: () -> Void
    @ObservedObject private var store: RecorderStore

    @Environment(\.openURL)
    private var openURL

    // MARK: - State
    @State private var isDiscarding = false

    // MARK: - Init
    init(take: Take, style: Style = .page, open: @escaping () -> Void = {}) {
        purpose = take.purpose
        store = take.store
        self.style = style
        self.open = open
    }

    // MARK: - Body
    var body: some View {
        HStack(spacing: isWide ? MacMetrics.Spacing.medium : MacMetrics.Spacing.small) {
            if isDiscarding { discardQuestion } else { content }
            if style == .floating, !isDiscarding { openButton }
        }
        .font(MacTypography.body)
        .padding(.horizontal, 14)
        .frame(maxWidth: isWide ? 620 : .infinity, minHeight: 56, maxHeight: 56)
        .modifier(TakeSurface(style: style))
        .animation(MacMetrics.animation, value: state.phase)
        .animation(MacMetrics.animation, value: isDiscarding)
        .onChange(of: state.phase) { isDiscarding = false }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacRecordingsIdentifiers.panel)
    }
}

// MARK: - Subviews
private extension TakeBar {

    var state: RecorderState { store.state }
    /// Only the small window has no room for everything.
    var isWide: Bool { style != .floating }

    @ViewBuilder var content: some View {
        switch state.phase {
        case .idle:
            ProgressView().controlSize(.small)
            Text("recorder.asking", bundle: .module).foregroundStyle(.secondary)
            Spacer(minLength: 0)
            Button { TakeCenter.shared.cancelStart() } label: { Text("recorder.cancel", bundle: .module) }
                .macButton(.quiet)
                .accessibilityIdentifier(MacRecordingsIdentifiers.cancel)
        case .recording, .paused: running
        case .saving, .uploading:
            ProgressView().controlSize(.small)
            Text(state.phase == .saving ? "recorder.saving" : "recorder.uploading", bundle: .module)
            Spacer(minLength: 0)
        case .failed: failure
        }
    }

    @ViewBuilder var running: some View {
        let isPaused = state.phase == .paused
        Circle()
            .fill(Theme.Colors.destructive)
            .frame(width: 9, height: 9)
            .opacity(isPaused ? 0.35 : 1)
            .accessibilityHidden(true)
        VStack(alignment: .leading, spacing: 1) {
            title.font(MacTypography.bodyStrong).lineLimit(1)
            if isWide || purpose.eventId != nil {
                subtitle.font(MacTypography.caption).foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .layoutPriority(1)
        Spacer(minLength: 0)
        TakeWaveform(levels: state.levels, isPaused: isPaused)
            .frame(minWidth: 42, maxWidth: isWide ? 158 : 46)
            .frame(height: 26)
        Text(verbatim: RecordingFormatting.clock(state.elapsedSeconds))
            .font(MacTypography.sectionTitle.weight(.regular).monospacedDigit())
            .fixedSize()
            .accessibilityIdentifier(MacRecordingsIdentifiers.clock)
        HStack(spacing: 4) {
            Button { store.send(isPaused ? .resume : .pause) } label: {
                Image(systemName: isPaused ? "record.circle" : "pause.fill")
            }
            .macButton(.icon)
            .macHelp(Text(isPaused ? "recorder.resume" : "recorder.pause", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.pause)
            stopButton
            Button { isDiscarding = true } label: { Image(systemName: "trash") }
                .macButton(.icon)
                .macHelp(Text("recorder.discard", bundle: .module))
                .accessibilityIdentifier(MacRecordingsIdentifiers.discard)
        }
    }

    var openButton: some View {
        Button(action: open) { Image(systemName: "arrow.up.forward.app") }
            .macButton(.icon)
            .macHelp(Text("recorder.open", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.openPage)
    }

    var stopButton: some View {
        Button { store.send(.stop) } label: {
            Image(systemName: "stop.circle.fill")
                .symbolRenderingMode(.palette)
                .foregroundStyle(.white, Theme.Colors.destructive)
                .font(MacTypography.sectionTitle)
                .imageScale(.large)
        }
        .macButton(.icon)
        .macHelp(Text("recorder.stop", bundle: .module))
        .accessibilityIdentifier(MacRecordingsIdentifiers.stop)
    }

    var title: Text {
        if case .event(_, let title?, _) = purpose, !title.isEmpty { return Text(verbatim: title) }
        return Text(state.phase == .paused ? "recorder.title.paused" : "recorder.title.new", bundle: .module)
    }

    var subtitle: Text {
        switch purpose {
        case .noEvent: Text("recorder.subtitle.noEvent", bundle: .module)
        case .event: Text(state.phase == .paused ? "recorder.title.paused" : "recorder.subtitle.event", bundle: .module)
        }
    }

    /// A recording that is thrown away is gone for good, so it is asked about in place.
    @ViewBuilder var discardQuestion: some View {
        Text("recorder.discard.confirm", bundle: .module).frame(maxWidth: .infinity, alignment: .leading)
        Button { isDiscarding = false } label: { Text("recorder.discard.keep", bundle: .module) }
            .macButton(.quiet)
            .accessibilityIdentifier(MacRecordingsIdentifiers.keep)
        Button { store.send(.discard) } label: {
            Text("recorder.discard", bundle: .module).foregroundStyle(Theme.Colors.destructive)
        }
        .macButton(.quiet)
        .accessibilityIdentifier(MacRecordingsIdentifiers.discardConfirm)
    }

    @ViewBuilder var failure: some View {
        Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange).accessibilityHidden(true)
        Text(verbatim: state.problemText)
            .lineLimit(3)
            .font(MacTypography.caption)
            .frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityIdentifier(MacRecordingsIdentifiers.problem)
        if state.problem == .permissionDenied {
            Button { openPrivacySettings() } label: { Text("recorder.openSettings", bundle: .module) }
                .macButton(.quiet)
                .accessibilityIdentifier(MacRecordingsIdentifiers.openSettings)
        }
        // Without a file there is nothing to throw away, only a message to close.
        Button { if state.problem == .uploadFailed { isDiscarding = true } else { store.send(.discard) } } label: {
            Text(state.problem == .uploadFailed ? "recorder.discard" : "recorder.close", bundle: .module)
        }
        .macButton(.quiet)
        .accessibilityIdentifier(MacRecordingsIdentifiers.discard)
        if state.canRetry {
            Button { store.send(.retry) } label: { Text("recorder.retry", bundle: .module) }
                .macButton(.primary)
                .fixedSize()
                .accessibilityIdentifier(MacRecordingsIdentifiers.retry)
        }
    }

    func openPrivacySettings() {
        let pane = "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone"
        if let url = URL(string: pane) { openURL(url) }
    }
}

// MARK: - Surface
/// What a take lies on: glass of its own, or a fill where a panel of glass is around it.
private struct TakeSurface: ViewModifier {

    let style: TakeBar.Style

    @ViewBuilder
    func body(content: Content) -> some View {
        switch style {
        case .page: content.macGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        case .panel:
            content.background(
                Color.primary.opacity(MacMetrics.Fill.hover), in: .rect(cornerRadius: MacMetrics.Radius.medium)
            )
        case .floating: content.macPanelGlass(.bar, in: .rect(cornerRadius: MacMetrics.Radius.large))
        }
    }
}

// MARK: - Problem
private extension RecorderState {

    var problemText: String {
        switch problem {
        case .permissionDenied: String(localized: "recorder.problem.permissionDenied", bundle: .module)
        case .startFailed: String(localized: "recorder.problem.startFailed", bundle: .module)
        case .anotherRecording: String(localized: "recorder.problem.anotherRecording", bundle: .module)
        case .captureFailed: String(localized: "recorder.problem.captureFailed", bundle: .module)
        case .importFailed: String(localized: "recorder.problem.importFailed", bundle: .module)
        case .uploadFailed:
            "\(String(localized: "recorder.problem.uploadFailed", bundle: .module)) \(failure.macMessage)"
        case nil: failure.macMessage
        }
    }
}

// MARK: - Waveform
/// The last loudness readings as bars, as many as there is room for, newest on the right; a paused take shows them
/// flat.
struct TakeWaveform: View {

    let levels: [Float]
    let isPaused: Bool
    private static let step: CGFloat = 4

    var body: some View {
        GeometryReader { proxy in
            let count = max(Int(proxy.size.width / Self.step), 1)
            HStack(spacing: 2) {
                ForEach(0..<count, id: \.self) { index in
                    Capsule()
                        .fill(Theme.Colors.destructive.opacity(isPaused ? 0.35 : 0.9))
                        .frame(width: 2, height: max(2, proxy.size.height * level(at: index, of: count)))
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityHidden(true)
    }

    private func level(at index: Int, of count: Int) -> CGFloat {
        let recent = levels.suffix(count)
        let offset = count - recent.count
        guard !isPaused, index >= offset else { return 0.08 }
        return CGFloat(max(recent[recent.startIndex + index - offset], 0.08))
    }
}

// MARK: - Place
extension View {

    /// The recording in hand at the bottom of this page, when it is for the same event as `purpose` or for none as it.
    func takeBar(for purpose: TakePurpose) -> some View {
        modifier(TakeBarPlace(purpose: purpose))
    }
}

private struct TakeBarPlace: ViewModifier {

    let purpose: TakePurpose
    @ObservedObject private var center = TakeCenter.shared

    func body(content: Content) -> some View {
        content
            .macBottomBar {
                if let take { TakeBar(take: take).padding(.horizontal, 20).padding(.vertical, 14) }
            }
            .showsTake(take != nil)
    }

    private var take: Take? {
        center.take.flatMap { $0.purpose.isFor(purpose) ? $0 : nil }
    }
}
