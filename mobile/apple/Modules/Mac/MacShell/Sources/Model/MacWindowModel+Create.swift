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
        guard creating?.losesDraft == true else {
            creating = nil
            return next()
        }
        afterDiscarding = next
        isDiscarding = true
    }

    /// The person lets the draft go.
    func discardDraft() {
        let next = afterDiscarding
        keepDraft()
        creating = nil
        next()
    }

    func keepDraft() {
        isDiscarding = false
        afterDiscarding = {}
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
