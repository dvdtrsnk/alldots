import AppKit
import MacKit

/// The Inbox pages with something that is not written yet. A page that closes is kept until its last change is saved,
/// and what was not sent waits for the next Inbox. The app asks here before it quits.
@MainActor
final class InboxWork {

    // MARK: - Properties
    static let shared = InboxWork()
    /// How long a save may take before the person who quits is asked.
    static let patience: Duration = .seconds(8)
    /// How long the editor of page content may take to hand its text over after its page closed.
    private static let handover: Duration = .milliseconds(1_100)
    private var desks: [ObjectIdentifier: InboxDesk] = [:]
    /// The end of each page that closed; cancelled when its desk is opened again or its session ends.
    private var closings: [ObjectIdentifier: Task<Void, Never>] = [:]
    /// What pages that closed left unsent, or refused and not read by the person, the last one at the end.
    private var left: [InboxWriting] = []
    /// Asks whether to quit without what is not saved.
    var confirmsLoss: @MainActor () -> Bool = InboxWork.askAboutLoss

    // MARK: - Methods
    /// What the last closed page left, for a new one to go on with: what is unsent before what is only to be told.
    func takeLeft() -> InboxWriting? {
        let index = left.lastIndex { !$0.isEmpty } ?? left.indices.last
        return index.map { left.remove(at: $0) }
    }

    func open(_ desk: InboxDesk) {
        MacOpenWork.shared.register(self)
        closings.removeValue(forKey: ObjectIdentifier(desk))?.cancel()
        desks[ObjectIdentifier(desk)] = desk
        left.removeAll { $0 === desk.writing }
    }

    /// The page of `desk` is gone. The desk stays until everything typed in it is written. Signing out drops the desks
    /// before their pages go; nothing of such a desk is kept, as the next Inbox may be another person's.
    func close(_ desk: InboxDesk) {
        let id = ObjectIdentifier(desk)
        guard desks[id] != nil else { return }
        desk.drafts.commit()
        let writing = desk.writing
        let isSending = writing.draft.isLocked(by: writing.capture.currentState)
        if !isSending, !writing.isEmpty { left.append(writing) }
        closings[id]?.cancel()
        closings[id] = Task {
            try? await Task.sleep(for: Self.handover)
            while desk.isSaving, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(50)) }
            guard !Task.isCancelled else { return }
            // Nobody observes the page any more, so the end of the capture this waited for is noticed here.
            writing.followCapture()
            // What was refused meanwhile is left too, unless the next page has it already.
            if !writing.isEmpty || writing.hasNews, !isKept(writing, beside: desk) { left.append(writing) }
            desks[id] = nil
            closings[id] = nil
        }
    }

    // MARK: - Private
    /// Whether something waits for the person: a text or a file that is not sent, or a change that was refused.
    private var isLeftOrRefused: Bool {
        left.contains(where: \.isLostByQuitting)
            || desks.values.contains { $0.isEditRefused || $0.writing.isLostByQuitting }
    }

    private func isKept(_ writing: InboxWriting, beside desk: InboxDesk) -> Bool {
        left.contains { $0 === writing } || desks.values.contains { $0 !== desk && $0.writing === writing }
    }

    /// Waits for what `desk` saves, but no longer than `patience`.
    private func settle(_ desk: InboxDesk) async {
        let deadline = ContinuousClock.now + Self.patience
        while desk.isSaving, ContinuousClock.now < deadline {
            try? await Task.sleep(for: .milliseconds(50))
        }
    }

    private static func askAboutLoss() -> Bool {
        let alert = NSAlert()
        alert.messageText = inboxText("inbox.quit.title")
        alert.informativeText = inboxText("inbox.quit.text")
        alert.addButton(withTitle: inboxText("inbox.quit.stay"))
        alert.addButton(withTitle: inboxText("inbox.quit.leave"))
        return alert.runModal() == .alertSecondButtonReturn
    }
}

// MARK: - Protocol conformance
extension InboxWork: MacWorkKeeping {

    var hasWork: Bool {
        isLeftOrRefused || desks.values.contains(where: \.hasUnsaved)
    }

    func finish() async -> Bool {
        let unsaved = desks.values.filter(\.hasUnsaved)
        for desk in unsaved { await desk.settled() }
        for desk in unsaved { await settle(desk) }
        // A capture that ended just now may not have been told to its page, or to the end of a closed one.
        (left + desks.values.map(\.writing)).forEach { $0.followCapture() }
        let isSaved = unsaved.allSatisfy { !$0.isSaving }
        return isSaved && !isLeftOrRefused || confirmsLoss()
    }

    func sessionEnded() {
        closings.values.forEach { $0.cancel() }
        closings = [:]
        (left + desks.values.map(\.writing)).forEach { $0.stop() }
        desks = [:]
        left = []
    }
}
