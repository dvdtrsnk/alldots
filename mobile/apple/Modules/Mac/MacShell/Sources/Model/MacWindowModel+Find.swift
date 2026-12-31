import AppKit

// MARK: - Find on the page
extension MacWindowModel {

    /// Opens the search on the page in front, or gives its field the keyboard again.
    public func find() {
        guard !isCovered else { return }
        if let finding { return finding.focus() }
        let pane = focusedPaneId
        let model = MacFindModel(root: { [weak self] in self?.searched(in: pane) })
        finding = model
    }

    /// What a search of the pane reads: its peek while that shows a page, its page otherwise.
    func searched(in pane: UUID) -> NSView? {
        if let peek = peekViews[pane]?(), peek.showsPage { return peek }
        return paneViews[pane]?()
    }

    public func findNext() { finding?.next() ?? find() }

    public func findPrevious() { finding?.previous() ?? find() }

    public func endFind() {
        finding?.end()
        finding = nil
    }
}
