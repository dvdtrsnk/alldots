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
    @State private var scrub = TranscriptScrub()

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
    var position: Double { scrub.position ?? player.position }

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
            value: Binding(get: { min(position, store.length) }, set: { seek(scrub.move(to: $0)) }),
            in: 0...max(store.length, 1)
        ) {
            Text("transcript.position", bundle: .module)
        } onEditingChanged: { isEditing in
            if isEditing { scrub.hold() } else { seek(scrub.letGo()) }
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

    func seek(_ seconds: Double?) {
        if let seconds { store.send(.seek(seconds: seconds)) }
    }

    func time(_ seconds: Double, prefix: String = "") -> some View {
        Text(verbatim: prefix + RecordingFormatting.clock(Int(seconds)))
            .font(MacTypography.caption.monospacedDigit())
            .foregroundStyle(.secondary)
    }
}

/// The slider of the player: held, it only shows where it is and the player goes there once it is let go; moved without
/// being held, as by VoiceOver, it moves the player at once.
struct TranscriptScrub {

    private var isHeld = false
    /// Where the held slider is.
    private(set) var position: Double?

    mutating func hold() { isHeld = true }

    /// Where the player is to go now, if anywhere.
    mutating func move(to seconds: Double) -> Double? {
        guard isHeld else { return seconds }
        position = seconds
        return nil
    }

    mutating func letGo() -> Double? {
        defer { self = TranscriptScrub() }
        return position
    }
}
