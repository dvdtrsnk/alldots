import CoreKit

/// The task or event whose Podrobnosti sheet is shown. Two targets are the same sheet when they name the same item:
/// the tab only says where what the sheet opens goes, and `opening` which page of an event the sheet opens on.
struct ItemDetailsTarget: Hashable {

    let kind: ItemKind
    let id: String
    /// The tab whose stack the sheet was presented over; what the event's page opens goes into the sheet while it
    /// covers that stack.
    var tab: AppTab?
    /// The page an event's sheet opens on; a task's sheet has only its Podrobnosti.
    var opening = EventSheetPage.details
}

// MARK: - Identity
extension ItemDetailsTarget {

    static func == (lhs: ItemDetailsTarget, rhs: ItemDetailsTarget) -> Bool {
        lhs.kind == rhs.kind && lhs.id == rhs.id
    }

    func hash(into hasher: inout Hasher) {
        hasher.combine(kind)
        hasher.combine(id)
    }
}
