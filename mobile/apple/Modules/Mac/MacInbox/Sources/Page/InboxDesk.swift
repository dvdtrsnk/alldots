import AppKit
import Combine
import CoreKit
import MacKit
import MacNotes

typealias InboxStore = ScreenStore<InboxState, InboxAction, InboxEffect>
typealias InboxCaptureStore = ScreenStore<InboxCaptureState, InboxCaptureAction, InboxCaptureEffect>
typealias InboxDayStore = ScreenStore<JournalState, JournalAction, JournalEffect>

/// What the parts of the Inbox share: its screen models, the row that is selected, what is typed and not sent yet, and
/// the last decision. It decides only what is on screen; what a card is and what a decision does is the shared layer's.
@MainActor
final class InboxDesk: ObservableObject {

    // MARK: - Outcome
    /// The text of a captured item as it is being changed.
    struct SourceEdit: Identifiable {

        let itemId: String
        let original: String
        let hasAttachments: Bool

        var id: String { itemId }
    }

    /// What the last decision of this visit did, told until the next one.
    struct Outcome: Equatable, Identifiable {

        let id: String
        let title: String
        let isApproved: Bool
        /// Whether what was created can be shown, which the server tells a moment after the decision.
        var canOpen: Bool
        /// A decided request of Semp cannot be taken back.
        let canUndo: Bool
        /// What is said of an item that was created in a space, which the Mac cannot show.
        var savedInSpace: String?

        /// Takes note of what the decision created.
        mutating func take(_ result: InboxResult) {
            if result.spaceId != nil {
                savedInSpace = result.savedInSpaceText
            } else if result.itemId != nil {
                canOpen = true
            }
        }
    }

    // MARK: - Dependencies
    let inbox: InboxStore
    /// What is written and not sent, which outlives the page.
    let writing: InboxWriting
    var capture: InboxCaptureStore { writing.capture }
    let day: InboxDayStore
    let drafts: InboxDrafts
    let attachments: InboxAttachments
    /// The caret in the page content of a card.
    let note = MacNoteFocus()
    let keyboard = InboxKeyboard()

    // MARK: - Published Properties
    /// The state of the Inbox, taken together with the selection that follows it.
    @Published var state: InboxState
    @Published var dayState: JournalState
    @Published private(set) var selection: InboxRowID?
    /// Only cards of this kind are listed.
    @Published var filter: InboxCardType?
    @Published var outcome: Outcome?
    /// Whether the last decision is being taken back, which takes the server a while: it deletes what was created.
    @Published var isUndoing = false
    /// The captured item whose text is being changed.
    @Published var editing: SourceEdit?
    /// The captured item the person asked to delete, until they confirm it.
    @Published var deleting: JournalInboxItem?
    /// Whether the selected row covers the list where there is no room for both.
    @Published var isDetailOpen = false
    /// The request of Semp the keyboard asked to approve, until the person confirms it.
    @Published var confirming: InboxCard?
    /// The field to put the keyboard into, by its key.
    @Published var wantedField: String?

    // MARK: - Properties
    /// The cards decided in this visit, oldest first, as the shared ViewModel remembers them.
    var decided: [String] = []
    /// The card whose decision is on its way.
    var deciding: (card: InboxCard, approved: Bool)?
    /// The card a taken back decision returns, to be selected once it is listed.
    var returning: String?
    private var isNoteDelivered = false
    /// What waits for the page content to be handed over, in the order it was asked for.
    private var settling: [@MainActor () -> Void] = []
    /// The attachments of the selected row whose pictures were asked for.
    private var prepared: [String] = []
    private var changes: Set<AnyCancellable> = []

    // MARK: - Init
    init(models: any ScreenModelFactory, work: InboxWork = .shared) {
        let inbox = InboxStore(models.makeInbox())
        let day = InboxDayStore(models.makeJournal(initialDay: IsoDay.string(from: .now)))
        self.inbox = inbox
        self.day = day
        state = inbox.state
        dayState = day.state
        writing = work.takeLeft() ?? InboxWriting(models: models)
        drafts = InboxDrafts { inbox.sendNow($0) }
        attachments = InboxAttachments(
            open: { owner, id in
                switch owner {
                case .card(let cardId): inbox.send(.openAttachment(cardId: cardId, attachmentId: id))
                case .item(let itemId): day.send(.openAttachment(entryId: itemId, attachmentId: id))
                }
            },
            close: { owner in
                switch owner {
                case .card: inbox.send(.closeAttachment)
                case .item: day.send(.closeAttachment)
                }
            }
        )
        follow()
    }

    private func follow() {
        inbox.$state.sink { [weak self] in self?.take($0) }.store(in: &changes)
        day.$state.sink { [weak self] in self?.take($0) }.store(in: &changes)
        // The views read the stores through the desk, so a change of theirs is one of the desk.
        writing.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }.store(in: &changes)
        capture.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }.store(in: &changes)
        attachments.objectWillChange.sink { [weak self] in self?.objectWillChange.send() }.store(in: &changes)
    }

    // MARK: - Reading
    var content: InboxContent? {
        if case .content(let content) = state { content } else { nil }
    }

    /// What was captured today, on the server and still on the device.
    var captured: [JournalInboxItem] { dayState.phase == .content ? dayState.inbox : [] }

    /// Whether the item can be changed: it is on the server, and no change of it is on its way.
    func isChangeable(_ item: JournalInboxItem) -> Bool {
        item.status != .waiting && !writing.isChanging(item.id)
    }

    /// Whether the captured text of the card can be changed.
    func isSourceChangeable(_ card: InboxCard) -> Bool {
        guard card.origin?.kind == .capture, let itemId = card.origin?.itemId else { return false }
        return !writing.isChanging(itemId)
    }

    var sections: [InboxSection] {
        InboxSection.sections(cards: content?.cards ?? [], filter: filter, captured: captured)
    }

    /// The kinds of cards there are, with how many of each, in the order of the stack.
    var kinds: [(type: InboxCardType, count: Int)] {
        var kinds: [(type: InboxCardType, count: Int)] = []
        for card in content?.cards ?? [] {
            if let index = kinds.firstIndex(where: { $0.type == card.type }) {
                kinds[index].count += 1
            } else {
                kinds.append((card.type, 1))
            }
        }
        return kinds
    }

    var card: InboxCard? {
        selection?.cardId.flatMap { id in content?.cards.first { $0.id == id } }
    }

    var item: JournalInboxItem? {
        selection?.itemId.flatMap { id in captured.first { $0.id == id } }
    }

    var canUndo: Bool { content?.canUndo == true && content?.busy == false }

    /// The cards of the list in its order.
    var cardOrder: [String] { sections.flatMap(\.rows).compactMap(\.id.cardId) }

    /// Where the selected card is among the listed ones, from 1.
    var position: (index: Int, count: Int)? {
        let order = cardOrder
        guard let id = card?.id, let index = order.firstIndex(of: id) else { return nil }
        return (index + 1, order.count)
    }
}

// MARK: - Selecting
extension InboxDesk {

    func select(_ id: InboxRowID?) {
        inOrder { [weak self] in
            guard let self, id != selection else { return }
            settle { [weak self] in self?.show(id) }
        }
    }

    /// Selects the row `steps` below the selected one, above it for a negative number; it stops at the ends of `rows`,
    /// the rows that are not folded away.
    func move(_ steps: Int, in rows: [InboxRowID]) {
        guard !rows.isEmpty else { return }
        inOrder { [weak self] in
            guard let self else { return }
            let index = selection.flatMap(rows.firstIndex).map { min(max($0 + steps, 0), rows.count - 1) }
            select(rows[index ?? (steps > 0 ? 0 : rows.count - 1)])
        }
    }

    func show(kind: InboxCardType?) {
        settle { [weak self] in
            guard let self else { return }
            filter = kind
            let isListed = selection.map { sections.flatMap(\.rows).map(\.id).contains($0) } ?? false
            if !isListed { show(cardOrder.first.map(InboxRowID.card)) }
        }
    }

    func show(_ id: InboxRowID?) {
        selection = id
        wantedField = nil
        attachments.select(shownAttachments?.files ?? [])
        guard let id else { return isDetailOpen = false }
        if let cardId = id.cardId { inbox.send(.show(cardId: cardId)) }
        prepareAttachments()
    }

    /// The files of what is selected.
    var shownAttachments: (files: [InboxAttachment], owner: InboxAttachments.Owner)? {
        if let card { return (card.origin?.attachments ?? [], .card(card.id)) }
        return item.map { ($0.attachments, .item($0.id)) }
    }

    /// Fetches the pictures of what is selected, once for each set of files.
    func prepareAttachments() {
        guard let shown = shownAttachments, shown.files.map(\.id) != prepared else { return }
        prepared = shown.files.map(\.id)
        attachments.prepare(shown.files, of: shown.owner)
    }
}

// MARK: - Settling
extension InboxDesk {

    /// Ends what is being typed and sends it, then runs `next`: a decision has to take the text the person sees, and
    /// leaving a card must not lose it. The editor of page content hands its text over a moment later, so then `next`
    /// waits for it, and so does everything asked for meanwhile.
    func settle(_ next: @escaping @MainActor () -> Void) {
        let mustWait = note.isEditing || !settling.isEmpty
        if settling.isEmpty { isNoteDelivered = false }
        if let window = keyboard.page?.window, window.firstResponder is any NSTextInputClient {
            window.makeFirstResponder(nil)
        }
        note.end()
        drafts.commit()
        guard mustWait else { return next() }
        settling.append(next)
        guard settling.count == 1 else { return }
        Task {
            // Nothing says that there was nothing to hand over, so the wait ends by itself.
            for _ in 0..<25 where !isNoteDelivered {
                try? await Task.sleep(for: .milliseconds(16))
            }
            let steps = settling
            settling = []
            steps.forEach { $0() }
        }
    }

    /// Runs `step`, which reads what is selected, after what waits for the page content and may select something else.
    func inOrder(_ step: @escaping @MainActor () -> Void) {
        if settling.isEmpty { step() } else { settling.append(step) }
    }

    /// Returns once what was typed is on its way.
    func settled() async {
        await withCheckedContinuation { continuation in settle { continuation.resume() } }
    }

    /// Whether something typed in a card is not on the server yet.
    var hasUnsaved: Bool { !drafts.isEmpty || note.isEditing || !settling.isEmpty || isSaving }

    /// Whether a change or a decision is on its way.
    var isSaving: Bool {
        guard case .content(let content) = inbox.currentState else { return writing.isSending }
        return writing.isSending || content.busy || content.cards.contains(where: \.saving)
    }

    /// Whether the last change of a card did not go through.
    var isEditRefused: Bool {
        if case .content(let content) = inbox.currentState { content.problem == .edit } else { false }
    }

    /// The editor of the page content `field` handed its Markdown over.
    func write(note text: String, in field: InboxField, of cardId: String) {
        inbox.sendNow(.setText(cardId: cardId, key: field.key, text: text))
        isNoteDelivered = true
    }
}

// MARK: - Captured text
extension InboxDesk {

    /// Opens the captured text of the row to be changed, with what was typed there before when it was left unsaved.
    func edit(_ id: InboxRowID) {
        if let item = captured.first(where: { InboxRowID.item($0.id) == id }), isChangeable(item) {
            editing = SourceEdit(
                itemId: item.id, original: item.text ?? "", hasAttachments: !item.attachments.isEmpty
            )
        } else if let card = content?.cards.first(where: { InboxRowID.card($0.id) == id }), isSourceChangeable(card),
                  let origin = card.origin, let itemId = origin.itemId {
            editing = SourceEdit(
                itemId: itemId, original: origin.text ?? "", hasAttachments: !origin.attachments.isEmpty
            )
        }
    }

    func draft(of edit: SourceEdit) -> String { writing.sourceDrafts[edit.itemId] ?? edit.original }

    func write(_ text: String, in edit: SourceEdit) {
        writing.sourceDrafts[edit.itemId] = text == edit.original ? nil : text
    }

    /// Ends the change of `edit`: saves `text`, or gives up without one.
    func end(_ edit: SourceEdit, saving text: String?) {
        writing.sourceDrafts[edit.itemId] = nil
        editing = nil
        guard let text, text != edit.original else { return }
        writing.save(text, of: edit.itemId)
    }

    func delete(_ item: JournalInboxItem) { writing.delete(item.id) }
}

// MARK: - Deciding
extension InboxDesk {

    /// Approves or discards the card `cardId`, the selected one without an id. A card that lacks a value is not
    /// approved: its first missing field gets the keyboard.
    func decide(approve: Bool, cardId: String? = nil) {
        inOrder { [weak self] in
            guard let self, let cardId = cardId ?? card?.id else { return }
            settle { [weak self] in self?.decide(cardId, approve: approve) }
        }
    }

    private func decide(_ cardId: String, approve: Bool) {
        guard case .content(let content) = inbox.currentState, !content.busy,
              let card = content.cards.first(where: { $0.id == cardId }) else { return }
        guard !approve || card.approvable == .ready else {
            NSSound.beep()
            show(.card(cardId))
            wantedField = card.missing.first?.key
            return
        }
        outcome = nil
        // A state from before the decision, still queued, would read as its end: the desk takes the busy one at once.
        inbox.sendNow(.dismissResult)
        deciding = (card, approve)
        inbox.sendNow(.decide(cardId: cardId, approve: approve))
    }

    /// Approves the selected card for a key. Return goes through the list fast, and an approved request of Semp is
    /// carried out at once and cannot be taken back, so that one is asked about first.
    func approveWithKey() {
        guard let card, card.type == .approval else { return decide(approve: true) }
        guard content?.busy == false else { return }
        Task {
            // A Return or an Enter that is still held would press the default button of the question.
            while [36, 76].contains(where: { CGEventSource.keyState(.combinedSessionState, key: $0) }) {
                try? await Task.sleep(for: .milliseconds(30))
            }
            if self.card?.id == card.id { confirming = card }
        }
    }

    func undo() {
        guard canUndo else { return }
        settle { [weak self] in
            guard let self, canUndo else { return }
            outcome = nil
            isUndoing = true
            inbox.sendNow(.undo)
        }
    }

    func openResult() {
        guard outcome?.canOpen == true else { return }
        inbox.send(.openResult)
        outcome = nil
    }

    func dismissOutcome() {
        outcome = nil
        inbox.send(.dismissResult)
    }
}
