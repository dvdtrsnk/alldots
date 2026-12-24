import CoreKit
import MacKit
import SwiftUI

/// The Inbox of a day: what was captured on it, and on today the row that captures more. Files dropped anywhere on
/// today's section are attached to what is being written.
struct JournalInboxSection: View {

    // MARK: - Dependencies
    let content: JournalPeriodContent
    @ObservedObject var diary: JournalStore
    @ObservedObject var capture: JournalCaptureStore
    @ObservedObject var draft: JournalCaptureDraft
    @Binding var isOpen: Bool
    let isInView: Bool

    // MARK: - State
    @State private var isDropTarget = false
    /// Whether the person asked for the older items of a long list too.
    @State private var showsAll = false

    // MARK: - Body
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            JournalFoldHeader(
                title: Text("journal.inbox", bundle: .module),
                count: content.inbox.count,
                isOpen: isOpen,
                identifier: MacJournalIdentifiers.inboxToggle
            ) { isOpen.toggle() }
            if isOpen {
                VStack(alignment: .leading, spacing: 0) {
                    rows.padding(.horizontal, -MacMetrics.Spacing.small)
                    if isToday {
                        JournalCaptureRow(
                            capture: capture,
                            draft: draft,
                            day: content.shown.start,
                            isDropTarget: isDropTarget,
                            isInView: isInView
                        )
                        .padding(.top, MacMetrics.Spacing.tiny)
                    }
                }
                .padding(.bottom, MacMetrics.Spacing.medium)
                .transition(.opacity)
            }
        }
        .accessibilityElement(children: .contain)
        .onDrop(of: isToday ? CaptureFile.droppedTypes : [], isTargeted: $isDropTarget) { providers in
            attach(providers)
            return true
        }
    }

    private var isToday: Bool { content.shown.start == diary.state.today }

    @ViewBuilder private var rows: some View {
        if content.inbox.isEmpty && !isToday {
            JournalEmptyRow(text: Text("journal.inbox.none", bundle: .module))
        }
        let hidden = showsAll ? 0 : Self.hiddenCount(of: content.inbox.count)
        if hidden > 0 { earlierButton(hidden) }
        ForEach(content.inbox.dropFirst(hidden)) { item in
            JournalInboxRow(item: item, diary: diary, capture: capture)
        }
    }

    private func earlierButton(_ count: Int) -> some View {
        Button { showsAll = true } label: {
            HStack(spacing: MacMetrics.Spacing.small) {
                Image(systemName: "chevron.up").font(.system(size: 10, weight: .semibold))
                Text(verbatim: String(
                    format: String(localized: "journal.inbox.earlier", bundle: .module), locale: .current, count
                ))
                Spacer(minLength: 0)
            }
            .font(MacTypography.body)
            .foregroundStyle(.secondary)
            .padding(.horizontal, MacMetrics.Spacing.small)
            .frame(minHeight: MacMetrics.tallRowHeight)
            .macRow()
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(MacJournalIdentifiers.inboxEarlier)
    }

    /// How many of the oldest items a list of `count` starts without: a long one shows its latest, so that the row
    /// that captures more and the note stay near the heading.
    static func hiddenCount(of count: Int) -> Int { count > longest ? count - latest : 0 }

    private static let longest = 12
    private static let latest = 8

    private func attach(_ providers: [NSItemProvider]) {
        isOpen = true
        guard let provider = providers.first else { return }
        Task {
            switch await Result.reading({ () throws(CaptureFileProblem) in try await CaptureFile.read(provider) }) {
            case .success(let file):
                draft.notice = providers.count > 1 ? .oneFile : nil
                capture.attach(file, holdingIn: draft)
            case .failure(let problem): draft.notice = .problem(problem)
            }
        }
    }
}

// MARK: - Capture
extension JournalCaptureStore {

    /// Sends a capture or a change of an item, which goes on when the page closes before it is written.
    func write(_ action: InboxCaptureAction) {
        send(action, keepingWhile: { $0.sending || !$0.changing.isEmpty })
    }

    /// Attaches `file` to the capture being written. While another one is being sent, whose end clears the attachment,
    /// `draft` holds the file until `attachHeld(in:)`.
    func attach(_ file: CaptureFile, holdingIn draft: JournalCaptureDraft) {
        guard !currentState.sending else {
            draft.heldFile = file
            return
        }
        send(.attach(filename: file.filename, mimeType: file.mimeType, base64: file.base64, source: file.source))
    }

    /// The capture is no longer being sent: the file picked meanwhile is attached to the next one.
    func attachHeld(in draft: JournalCaptureDraft) {
        guard !currentState.sending, let file = draft.heldFile else { return }
        draft.heldFile = nil
        attach(file, holdingIn: draft)
    }

    /// Attaches `file` to the item `itemId`, captured before.
    func attach(_ file: CaptureFile, to itemId: String) {
        write(.attachToItem(
            itemId: itemId,
            filename: file.filename,
            mimeType: file.mimeType,
            base64: file.base64,
            source: file.source
        ))
    }
}
