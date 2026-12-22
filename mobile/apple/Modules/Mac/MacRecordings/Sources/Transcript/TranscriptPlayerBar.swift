import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The player under a transcript: play and pause, back and forward, the position with a slider to move it, and the
/// speed.
struct TranscriptPlayerBar: View {

    // MARK: - Constants
    /// How far one step back or forward goes, in seconds.
    static let skip = 15.0

    // MARK: - Dependencies
    @ObservedObject var store: TranscriptStore

    // MARK: - State
    /// Where the slider is held, until it is let go.
    @State private var scrubbing: Double?

    // MARK: - Body
    var body: some View {
        if player.failed {
            bar {
                Image(systemName: "speaker.slash").foregroundStyle(.secondary).accessibilityHidden(true)
                Text("transcript.player.failed", bundle: .module).foregroundStyle(.secondary)
                Spacer(minLength: 0)
            }
        } else if player.available {
            bar { controls }
        }
    }
}

// MARK: - Subviews
private extension TranscriptPlayerBar {

    var player: TranscriptPlayer { store.state.player }
    var position: Double { scrubbing ?? player.position }

    func bar(@ViewBuilder _ content: () -> some View) -> some View {
        HStack(spacing: 10, content: content)
            .font(MacTypography.body)
            .padding(.horizontal, 16)
            .frame(height: 50)
            .background(MacColors.page)
            .overlay(alignment: .top) { Rectangle().fill(MacColors.separator).frame(height: 1) }
    }

    @ViewBuilder var controls: some View {
        HStack(spacing: 2) {
            Button { store.skip(-Self.skip) } label: { Image(systemName: "gobackward.15") }
                .macHelp(Text("transcript.back", bundle: .module))
            Button { store.send(.togglePlay) } label: {
                Image(systemName: player.playing ? "pause.fill" : "play.fill")
                    .font(.system(size: 17))
                    .foregroundStyle(Theme.Colors.appAccent)
            }
            .macHelp(Text(player.playing ? "transcript.pause" : "transcript.play", bundle: .module))
            .accessibilityIdentifier(MacRecordingsIdentifiers.play)
            Button { store.skip(Self.skip) } label: { Image(systemName: "goforward.15") }
                .macHelp(Text("transcript.forward", bundle: .module))
        }
        .buttonStyle(.macIcon)
        time(position).frame(minWidth: 46, alignment: .trailing)
        Slider(
            value: Binding(get: { min(position, store.length) }, set: { scrubbing = $0 }),
            in: 0...max(store.length, 1)
        ) {
            Text("transcript.position", bundle: .module)
        } onEditingChanged: { isEditing in
            guard !isEditing, let target = scrubbing else { return }
            store.send(.seek(seconds: target))
            scrubbing = nil
        }
        .labelsHidden()
        .controlSize(.small)
        .accessibilityIdentifier(MacRecordingsIdentifiers.scrubber)
        time(max(store.length - position, 0), prefix: "-").frame(minWidth: 52, alignment: .leading)
        Button { store.send(.cycleRate) } label: {
            Text(verbatim: "\(player.rate.formatted(.number.precision(.fractionLength(0...1))))\u{00D7}")
                .fontWeight(.medium)
                .monospacedDigit()
                .frame(minWidth: 26)
        }
        .buttonStyle(.macQuiet)
        .macHelp(Text("transcript.rate", bundle: .module))
        .accessibilityIdentifier(MacRecordingsIdentifiers.rate)
    }

    func time(_ seconds: Double, prefix: String = "") -> some View {
        Text(verbatim: prefix + RecordingFormatting.clock(Int(seconds)))
            .font(MacTypography.caption.monospacedDigit())
            .foregroundStyle(.secondary)
    }
}
