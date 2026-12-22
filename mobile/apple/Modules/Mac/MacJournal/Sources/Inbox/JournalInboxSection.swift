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
        ForEach(content.inbox) { item in
            JournalInboxRow(item: item, diary: diary, capture: capture)
        }
    }

    private func attach(_ providers: [NSItemProvider]) {
        isOpen = true
        guard let provider = providers.first else { return }
        Task {
            switch await Result.reading({ () throws(CaptureFileProblem) in try await CaptureFile.read(provider) }) {
            case .success(let file):
                draft.notice = providers.count > 1 ? .oneFile : nil
                capture.attach(file)
            case .failure(let problem): draft.notice = .problem(problem)
            }
        }
    }
}

// MARK: - Capture
extension JournalCaptureStore {

    /// Attaches `file` to the capture being written, once the one being sent, whose end clears the attachment, is gone.
    func attach(_ file: CaptureFile) {
        guard !state.sending else {
            Task {
                for await state in $state.values where !state.sending { break }
                attach(file)
            }
            return
        }
        send(.attach(filename: file.filename, mimeType: file.mimeType, base64: file.base64, source: file.source))
    }

    /// Attaches `file` to the item `itemId`, captured before.
    func attach(_ file: CaptureFile, to itemId: String) {
        send(.attachToItem(
            itemId: itemId,
            filename: file.filename,
            mimeType: file.mimeType,
            base64: file.base64,
            source: file.source
        ))
    }
}
