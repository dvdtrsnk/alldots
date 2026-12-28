import Combine
import CoreKit
import Foundation
import MacKit

typealias MailComposeStore = ScreenStore<MailComposeState, MailComposeAction, MailComposeEffect>

/// A message being written: what the person typed, over the shared model that keeps the recipients, the files and the
/// draft. It outlives the view it is written in, so that what is typed reaches the drafts also when the view goes away.
@MainActor
final class MailComposition: ObservableObject {

    // MARK: - Dependencies
    let start: MailComposeStart
    let store: MailComposeStore
    /// What a new message starts with.
    private let letter: MailLetter

    // MARK: - Published Properties
    @Published var subject = ""
    @Published var text = ""
    /// What is typed into the header fields and is no recipient yet.
    @Published var typed: [MailRecipientField: String] = [:]
    @Published private(set) var isSeeded = false
    /// Whether the person may write already. What they write before the quote of a reply comes goes over it.
    @Published private(set) var isWritable = false
    /// Why something of what was attached last is missing.
    @Published private(set) var fileProblem: MailFileProblem?
    /// How often the person gave files that are still being read.
    @Published private var readings = 0

    // MARK: - Properties
    /// The message was sent, discarded or closed: nothing of it is left to keep.
    private(set) var isFinished = false
    /// Whether the drafts hold a version of it that the person wanted there.
    private(set) var isInDrafts: Bool
    private var isReady = false
    private var stored = MailWriting()
    /// What the save under way was asked to store. The person may type on meanwhile.
    private var saving: MailWriting?
    /// Files that came before there was an account to write from, without which the shared layer takes none.
    private var waitingFiles: [MailComposeFile] = []
    /// The last reading of files, which begins once the one before it ended, so that the files keep their order.
    private var reading: Task<Void, Never>?
    private var changes: Set<AnyCancellable> = []

    // MARK: - Init
    init(start: MailComposeStart, letter: MailLetter = MailLetter(), models: any ScreenModelFactory) {
        self.start = start
        self.letter = letter
        subject = letter.subject
        text = letter.body
        if case .draft = start { isInDrafts = true } else { isInDrafts = false }
        store = ScreenStore(models.makeMailCompose(start: start))
        // Nothing has to come for a blank message, so the person writes while the accounts are read.
        isSeeded = start == .new
        isWritable = isSeeded || start.isReply
        store.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }.store(in: &changes)
        store.$state.sink { [weak self] in self?.follow($0) }.store(in: &changes)
    }

    // MARK: - Reading
    var state: MailComposeState { store.state }

    var writing: MailWriting { MailWriting(state: store.currentState, subject: subject, body: text) }

    /// Whether files are being read, which are no part of the message yet.
    var isReading: Bool { readings > 0 }

    /// Whether going away would lose something the drafts do not have.
    var losesWriting: Bool {
        guard isWritable, !isFinished else { return false }
        if isReading || !waitingFiles.isEmpty { return true }
        return !uncommitted.isEmpty || !writing.isBlank && writing != stored
    }

    var canSend: Bool {
        state.phase == .editing && state.sendPhase != .sending && !isReading
            && !(state.toRecipients.isEmpty && (typed[.primary] ?? "").isEmpty)
            && state.attachments.allSatisfy { $0.phase == .ready }
    }

    private var uncommitted: [MailRecipient] {
        MailRecipientField.allCases.flatMap { MailAddressText.recipients(in: typed[$0] ?? "") }
            .filter(\.hasValidAddress)
    }
}

// MARK: - Writing
extension MailComposition {

    /// Adds the recipients typed into `field`. What is no address stays to be corrected, and the shared layer says that
    /// it is none; answers whether nothing stayed.
    @discardableResult
    func commit(_ field: MailRecipientField) -> Bool {
        // The recipients taken before the editor is ready would be lost, so they wait in their field.
        guard store.currentState.phase == .editing else { return false }
        let found = MailAddressText.recipients(in: typed[field] ?? "")
        found.forEach { store.send($0.adding(to: field)) }
        typed[field] = found.filter { !$0.hasValidAddress }.map(\.address).joined(separator: " ")
        return typed[field, default: ""].isEmpty
    }

    /// Adds a person suggested for `field` in the place of what is typed there. Before the editor is ready the typed
    /// text waits, as in `commit`.
    func add(_ person: MailSuggestion, to field: MailRecipientField) {
        guard store.currentState.phase == .editing else { return }
        store.send(.addRecipient(name: person.name, address: person.address, field: field))
        typed[field] = ""
    }

    private func commitAll() -> Bool {
        MailRecipientField.allCases.map { commit($0) }.allSatisfy(\.self)
    }

    /// Reads the files the person picked, pasted or dropped on the message, attaches them, and says why when one of
    /// them is missing.
    func attach(_ source: MailFileSource) {
        if !isReading { fileProblem = nil }
        readings += 1
        reading = Task { [weak self, reading] in
            await reading?.value
            let read = await MailFileReader.read(source)
            self?.attach(read)
        }
    }

    private func attach(_ read: MailReadFiles) {
        readings -= 1
        guard !isFinished else { return }
        // Those read before, while others waited, may have had a problem too.
        fileProblem = read.problem ?? fileProblem
        waitingFiles += read.files
        attachWaiting()
    }

    /// Sends the message, unless a header still holds something that is no address.
    func send() {
        guard canSend, commitAll() else { return }
        store.send(.send(subject: subject, body: text))
    }

    func save(closing: Bool = false) {
        _ = commitAll()
        saving = writing
        // The state after the save before this one, still queued, would read as the end of this one.
        store.sendNow(.saveDraft(subject: subject, body: text, close: closing))
    }

    /// Closes without saving: a draft made only for this message goes, one that was there stays as it was.
    func abandon() { store.send(.cancel) }

    func discard() { store.send(.discard) }

    func finish() { isFinished = true }
}

// MARK: - Keeping
extension MailComposition {

    /// Brings what is written to the drafts, and answers whether nothing was lost. It goes on without a view.
    func keep() async -> Bool {
        guard await areFilesRead() else { return false }
        if losesWriting { await wait { $0.phase != .loading } }
        // Without a view nobody hands the states over, and the save needs what this one brings into the fields.
        follow(store.currentState)
        guard store.currentState.phase == .editing else { return !losesWriting }
        let following = Task { [weak self, store] in
            await store.observe { [weak self] effect in
                switch effect {
                case .close: self?.isFinished = true
                }
            }
        }
        defer { following.cancel() }
        if store.currentState.sendPhase == .sending { await wait { $0.sendPhase != .sending } }
        if store.currentState.sendPhase == .sent { isFinished = true }
        if isFinished { return true }
        guard losesWriting else {
            abandon()
            await wait { $0.discardFailed }
            return true
        }
        guard store.currentState.senderId != nil else { return false }
        let hasFiles = await hasFiles()
        if isFinished { return true }
        guard hasFiles else { return false }
        save(closing: true)
        await wait { $0.savePhase == .failed }
        return isFinished
    }

    /// Saves what is written while its view stays, and answers whether nothing would be lost by leaving. A message on
    /// its way out is waited for.
    func saveToDrafts() async -> Bool {
        guard await areFilesRead() else { return false }
        await wait { $0.phase != .loading && $0.sendPhase != .sending }
        follow(store.currentState)
        if isFinished || store.currentState.sendPhase == .sent { return true }
        guard store.currentState.phase == .editing, store.currentState.senderId != nil else { return false }
        let hasFiles = await hasFiles()
        if isFinished { return true }
        guard hasFiles else { return false }
        save()
        await wait { $0.savePhase != .saving }
        return store.currentState.savePhase == .saved
    }

    /// Waits for the files being read, and answers whether none of them is missing.
    private func areFilesRead() async -> Bool {
        guard isReading else { return true }
        await wait { _ in !isReading }
        return isFinished || !isReading && fileProblem == nil
    }

    /// Waits for the files on their way into the draft, which would stop with the editor, and answers whether all of
    /// them got there.
    private func hasFiles() async -> Bool {
        let coming = store.currentState.attachments.filter { $0.phase == .uploading }.map(\.id)
        await wait { $0.attachments.allSatisfy { $0.phase != .uploading } }
        return store.currentState.attachments.allSatisfy { !coming.contains($0.id) || $0.phase == .ready }
    }

    /// Waits until the message is finished or `condition` holds, for as long as the server may take to answer.
    private func wait(until condition: (MailComposeState) -> Bool) async {
        let end = ContinuousClock.now + .seconds(150)
        while !isFinished, !condition(store.currentState), ContinuousClock.now < end {
            try? await Task.sleep(for: .milliseconds(40))
        }
    }
}

// MARK: - Private
private extension MailComposition {

    func follow(_ state: MailComposeState) {
        if state.phase == .editing && !isReady {
            isReady = true
            if !isSeeded { seed(state) }
            stored.senderId = state.senderId
            letter.recipients.forEach { store.send(.addAddress($0, field: .primary)) }
            letter.copies.forEach { store.send(.addAddress($0, field: .copy)) }
        }
        if isReady { attachWaiting() }
        if state.sendPhase == .sent { isFinished = true }
        switch state.savePhase {
        case .saved:
            guard let written = saving else { return }
            stored = written
            saving = nil
            isInDrafts = true
        case .failed: saving = nil
        case .idle, .saving: break
        }
    }

    func attachWaiting() {
        let current = store.currentState
        guard isReady, current.phase == .editing, current.senderId != nil, !waitingFiles.isEmpty else { return }
        let files = waitingFiles
        waitingFiles = []
        store.send(.attachFiles(files, subject: subject, body: text))
    }

    /// Puts the draft into the fields.
    func seed(_ state: MailComposeState) {
        stored = MailWriting(state: state, subject: state.initialSubject, body: state.initialBody)
        if subject.isEmpty { subject = state.initialSubject }
        text += state.initialBody
        isSeeded = true
        isWritable = true
    }
}

// MARK: - Start
extension MailComposeStart {

    /// An answer in a thread, whose recipients and quote the server prepares; a draft and a forward start from more.
    var isReply: Bool {
        switch self {
        case .reply(_, _, let mode), .projectReply(_, let mode, _): return mode != .forward
        case .new, .draft: return false
        }
    }
}
