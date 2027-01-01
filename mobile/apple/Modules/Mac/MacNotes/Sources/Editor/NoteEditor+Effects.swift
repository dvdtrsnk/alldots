import CoreKit
import MacKit

// MARK: - Effects
extension NoteEditor {

    /// Does what the shared model asks of the page around the note.
    func handle(_ effect: NoteEditorEffect) {
        switch effect {
        case .openPage(let pageId, _, let focusTitle):
            if focusTitle { NoteTitleStart.typed[pageId] = typedAhead?.text }
            typedAhead = nil
            let trail = options.trail + [options.title ?? face.title]
            let subpage = MacDestination.note(
                itemId: pageId, trail: trail, focusTitle: focusTitle, spaceId: options.spaceId
            ).withoutSharedTrail
            show(subpage: subpage, isNew: focusTitle)
        case .pendingMark(let mark): pend(mark)
        case .textChanged(let markdown, let shown):
            owesText = false
            options.onTextChanged(markdown, shown)
        case .close:
            if !options.isEmbedded { navigator.leave() }
        }
    }

    /// Shows the subpage the shared model answered with: a new one in place of this page, any other where the click
    /// asked for.
    func show(subpage: MacDestination, isNew: Bool) {
        let asked = isNew ? .current : requestedDisposition
        requestedDisposition = nil
        navigator.open(subpage, asked ?? subpage.naturalDisposition)
    }
}
