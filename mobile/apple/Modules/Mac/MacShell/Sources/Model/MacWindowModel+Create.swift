import MacKit

// MARK: - Quick create
extension MacWindowModel {

    public func create(_ what: MacQuickCreate) {
        leaveCreate { [weak self] in
            guard let self else { return }
            isSearching = false
            finished = nil
            creating = MacCreateNavigation(what, window: self)
        }
    }

    /// Closes the quick create panel as the person does, who is asked first when it holds a draft.
    public func endCreate() { leaveCreate {} }

    /// Closes the quick create panel and goes on with `next`, once the person let a draft in it go.
    func leaveCreate(_ next: @escaping () -> Void) {
        guard losesDraft else {
            creating = nil
            return next()
        }
        ask { if $0 { next() } }
    }

    /// Whether the window can close at once. When the quick create panel holds a draft the person is asked about it
    /// instead, and `close` runs once they let it go.
    public func mayClose(_ close: @escaping () -> Void) -> Bool {
        guard losesDraft else { return true }
        leaveCreate(close)
        return false
    }

    /// Whether closing the window would lose what was typed into the quick create panel.
    public var losesDraft: Bool { creating?.losesDraft == true }

    /// Asks whether the draft may go, before the app quits or the person signs out; false when it is to stay.
    public func letDraftGo() async -> Bool {
        guard losesDraft else { return true }
        return await withCheckedContinuation { answer in ask { answer.resume(returning: $0) } }
    }

    /// Asks about the draft for `answered`. Whoever asked before is told that the draft stays, and the question that is
    /// already on the screen, which is about the same draft, is answered to the newest one that asks.
    private func ask(_ answered: @escaping (Bool) -> Void) {
        keepDraft()
        self.answered = answered
        isDiscarding = true
    }

    /// The person lets the draft go.
    func discardDraft() {
        creating = nil
        answer(true)
    }

    /// The draft stays, and what would have closed it does not go on.
    public func keepDraft() { answer(false) }

    private func answer(_ goes: Bool) {
        let answered = answered
        self.answered = { _ in }
        isDiscarding = false
        answered(goes)
    }

    /// Closes the quick create panel of `creation`, if it is still the one that is open.
    func endCreate(_ creation: MacCreateNavigation) {
        guard creating === creation else { return }
        keepDraft()
        finished = creation
        creating = nil
    }

    /// Whether the panel of `creation` is open or was closed last, and by itself.
    func isInUse(_ creation: MacCreateNavigation) -> Bool { creating === creation || finished === creation }
}
