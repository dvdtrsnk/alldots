import AppKit

// MARK: - Find on the page
extension MacWindowModel {

    /// Opens the search on the page in front, or gives its field the keyboard again.
    public func find() {
        guard !isCovered else { return }
        if let finding { return finding.focus() }
        let pane = focusedPaneId
        let model = MacFindModel(root: { [weak self] in self?.paneViews[pane]?() })
        finding = model
    }

    public func findNext() { finding?.next() ?? find() }

    public func findPrevious() { finding?.previous() ?? find() }

    public func endFind() {
        finding?.end()
        finding = nil
    }
}
