import CoreKit
import DesignSystem
import MacKit
import SwiftUI

/// The words of a recording by speaker, with a search. While it plays, the list keeps the words being said in view,
/// until the person scrolls away from them; a button goes back.
struct TranscriptWords: View {

    // MARK: - Dependencies
    @ObservedObject var store: TranscriptStore
    let isSearching: FocusState<Bool>.Binding

    // MARK: - State
    /// Whether the list goes with the player.
    @State private var isFollowing = true

    // MARK: - Body
    var body: some View {
        VStack(spacing: 0) {
            search
            Rectangle().fill(MacColors.separator).frame(height: 1)
            if state.segments.isEmpty {
                MacStatusView(.empty(title: Text("transcript.noHits", bundle: .module), symbol: "text.magnifyingglass"))
            } else {
                words
            }
        }
    }
}

// MARK: - Subviews
private extension TranscriptWords {

    var state: TranscriptState { store.state }
    var activeIndex: Int? { state.segments.first(where: \.active)?.index }

    var search: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary).accessibilityHidden(true)
            TextField(text: Binding(get: { state.query }, set: { store.send(.search($0)) })) {
                Text("transcript.search", bundle: .module)
            }
            .textFieldStyle(.plain)
            .focused(isSearching)
            .onKeyPress(.escape) {
                if state.query.isEmpty { isSearching.wrappedValue = false } else { store.send(.search("")) }
                return .handled
            }
            .accessibilityIdentifier(MacRecordingsIdentifiers.search)
            if !state.query.isEmpty {
                Text(state.matchCount, format: .number).monospacedDigit().foregroundStyle(.secondary)
                Button { store.send(.search("")) } label: { Image(systemName: "xmark.circle.fill") }
                    .buttonStyle(.macIcon)
                    .macHelp(Text("transcript.search.clear", bundle: .module))
            }
        }
        .font(MacTypography.body)
        .padding(.leading, 24)
        .padding(.trailing, 12)
        .frame(height: 38)
    }

    var words: some View {
        ScrollViewReader { reader in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(state.segments.enumerated()), id: \.element.index) { place, segment in
                        TranscriptSegment(
                            segment: segment,
                            query: state.query,
                            showsSpeaker: place == 0 || state.segments[place - 1].speaker != segment.speaker
                                || !state.query.isEmpty,
                            isMenuOpen: state.speakerMenu == segment.speaker,
                            store: store
                        )
                        .id(segment.index)
                    }
                }
                .frame(maxWidth: MacMetrics.readingWidth)
                .padding(.horizontal, 12)
                .padding(.vertical, 10)
                .frame(maxWidth: .infinity)
            }
            .onScrollPhaseChange { _, phase in
                if phase == .interacting || phase == .tracking { isFollowing = false }
            }
            .onChange(of: activeIndex) { _, index in
                guard isFollowing, state.player.playing, state.query.isEmpty, let index else { return }
                withAnimation(MacMetrics.animation) { reader.scrollTo(index, anchor: .center) }
            }
            .overlay(alignment: .bottom) {
                if !isFollowing, state.player.playing, state.query.isEmpty, let index = activeIndex {
                    followButton {
                        isFollowing = true
                        withAnimation(MacMetrics.animation) { reader.scrollTo(index, anchor: .center) }
                    }
                }
            }
            .onChange(of: state.player.playing) { _, isPlaying in if isPlaying { isFollowing = true } }
        }
    }

    func followButton(_ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label { Text("transcript.follow", bundle: .module) } icon: { Image(systemName: "arrow.down.to.line") }
                .foregroundStyle(.primary)
        }
        .buttonStyle(.macQuiet)
        .background(MacColors.floating, in: .capsule)
        .overlay { Capsule().strokeBorder(MacColors.separator) }
        .shadow(color: .black.opacity(0.14), radius: 8, y: 2)
        .padding(.bottom, 12)
        .accessibilityIdentifier(MacRecordingsIdentifiers.follow)
    }
}

// MARK: - Segment
/// What one voice said: who, when and the words. The time plays from there; the name says who the voice is.
private struct TranscriptSegment: View {

    // MARK: - Dependencies
    let segment: TranscriptSegmentRow
    let query: String
    /// Whether the voice is named: not when it only goes on.
    let showsSpeaker: Bool
    /// Whether the voice is the one being given to somebody.
    let isMenuOpen: Bool
    /// Not observed, so that the lines a tick of the player leaves alone are not drawn again.
    let store: TranscriptStore
    @State private var isHovering = false
    @Environment(\.macTextScale)
    private var textScale

    // MARK: - Body
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            timeButton
            VStack(alignment: .leading, spacing: 2) {
                if showsSpeaker { TranscriptSpeaker(segment: segment, isMenuOpen: isMenuOpen, store: store) }
                Text(highlighted)
                    .font(.system(size: 14 * textScale))
                    .lineSpacing(2)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
        }
        .padding(.horizontal, 8)
        .padding(.top, showsSpeaker ? 8 : 3)
        .padding(.bottom, 3)
        .background(
            segment.active ? Theme.Colors.appAccent.opacity(0.1) : Color.clear,
            in: .rect(cornerRadius: MacMetrics.Radius.small)
        )
        .contentShape(.rect)
        .macHover($isHovering)
        .contextMenu {
            Button(action: play) { Text("transcript.playFrom", bundle: .module) }
            Button {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(segment.text, forType: .string)
            } label: {
                Text("transcript.copy", bundle: .module)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(MacRecordingsIdentifiers.segmentPrefix + String(segment.index))
    }

    private var timeButton: some View {
        let isLit = segment.active || isHovering
        return Button(action: play) {
            HStack(spacing: 3) {
                Image(systemName: "play.fill").font(.system(size: 7)).opacity(isHovering ? 1 : 0)
                Text(verbatim: RecordingFormatting.clock(Int(segment.startsAt)))
                    .font(MacTypography.caption.monospacedDigit())
            }
            .foregroundStyle(isLit ? Theme.Colors.appAccent : Color.secondary)
            .frame(width: 58, alignment: .trailing)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .help(Text("transcript.playFrom", bundle: .module))
        .accessibilityLabel(Text("transcript.playFrom", bundle: .module))
        .accessibilityValue(Text(verbatim: RecordingFormatting.clock(Int(segment.startsAt))))
        .accessibilityIdentifier(MacRecordingsIdentifiers.timePrefix + String(segment.index))
    }

    private func play() {
        store.send(.seek(seconds: segment.startsAt))
        if !store.state.player.playing { store.send(.togglePlay) }
    }

    /// The words with what the search found marked.
    private var highlighted: AttributedString { TranscriptHighlight.mark(query, in: segment.text) }
}

/// What a search marks in the words.
enum TranscriptHighlight {

    /// `text` with every place `query` is in it marked, whatever the case, as the search finds it.
    static func mark(_ query: String, in text: String) -> AttributedString {
        var marked = AttributedString(text)
        let query = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !query.isEmpty else { return marked }
        var from = text.startIndex
        while let found = text.range(
            of: query, options: .caseInsensitive, range: from..<text.endIndex
        ) {
            if let range = Range(found, in: marked) { marked[range].backgroundColor = .yellow.opacity(0.45) }
            from = found.upperBound
        }
        return marked
    }
}

// MARK: - Speaker
/// Whose voice it is, with the popover that gives the voice to a participant of the event.
private struct TranscriptSpeaker: View {

    // MARK: - Dependencies
    let segment: TranscriptSegmentRow
    let isMenuOpen: Bool
    let store: TranscriptStore
    /// Whether the popover belongs to this line: a voice speaks on many.
    @State private var isAsking = false

    // MARK: - Body
    var body: some View {
        Button {
            isAsking = true
            store.send(.openSpeakerMenu(speaker: segment.speaker))
        } label: {
            HStack(spacing: 6) {
                Circle().fill(color).frame(width: 8, height: 8)
                Text(verbatim: segment.label).font(.system(size: 12.5, weight: .semibold))
                if !segment.mapped {
                    Text("transcript.assign", bundle: .module)
                        .font(MacTypography.caption)
                        .foregroundStyle(Theme.Colors.appAccent)
                }
            }
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacRecordingsIdentifiers.speakerPrefix + String(segment.index))
        .macPopover(isPresented: isShown, edge: .trailing, width: 240) {
            TranscriptSpeakerChoice(store: store, isMapped: segment.mapped)
        }
        // Choosing somebody closes the menu in the state; the next menu of the voice may be another line's.
        .onChange(of: isMenuOpen) { _, isOpen in if !isOpen { isAsking = false } }
    }

    private var isShown: Binding<Bool> {
        Binding(
            get: { isAsking && isMenuOpen },
            set: { isOpen in
                guard !isOpen else { return }
                isAsking = false
                // The menu of another voice can be open by the time this popover has closed.
                if store.currentState.speakerMenu == segment.speaker { store.send(.closeSpeakerMenu) }
            }
        )
    }

    private var color: Color {
        let palette: [Color] = [.indigo, .teal, .pink, .orange, .green]
        guard segment.mapped else { return .gray }
        return palette[segment.speaker.unicodeScalars.reduce(0) { $0 + Int($1.value) } % palette.count]
    }
}

/// The participants a voice can be given to.
private struct TranscriptSpeakerChoice: View {

    // MARK: - Dependencies
    @ObservedObject var store: TranscriptStore
    let isMapped: Bool

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            Text("transcript.speakerMenu.title", bundle: .module)
                .font(MacTypography.groupHeader)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
            if store.state.candidatesLoading {
                ProgressView().controlSize(.small).padding(.horizontal, 8).padding(.bottom, 6)
            } else if store.state.candidates.isEmpty {
                Text("transcript.speakerMenu.none", bundle: .module)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 8)
                    .padding(.bottom, 6)
            }
            ForEach(store.state.candidates) { candidate in
                row(Text(verbatim: candidate.name), isCurrent: candidate.current) {
                    store.write(.assignSpeaker(personId: candidate.personId))
                }
                .accessibilityIdentifier(MacRecordingsIdentifiers.candidatePrefix + candidate.personId)
            }
            if isMapped {
                Divider().padding(.vertical, 4)
                row(Text("transcript.speakerMenu.clear", bundle: .module).foregroundStyle(Theme.Colors.destructive)) {
                    store.write(.assignSpeaker(personId: nil))
                }
                .accessibilityIdentifier(MacRecordingsIdentifiers.clearSpeaker)
            }
        }
        .padding(6)
    }

    private func row(_ title: Text, isCurrent: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack {
                title.lineLimit(1)
                Spacer(minLength: 8)
                if isCurrent { Image(systemName: "checkmark").foregroundStyle(Theme.Colors.appAccent) }
            }
            .padding(.horizontal, 8)
            .frame(height: MacMetrics.rowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        // A change that runs would drop the choice.
        .disabled(store.state.working)
        .accessibilityAddTraits(isCurrent ? .isSelected : [])
    }
}
