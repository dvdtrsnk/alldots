/// Accessibility identifiers of the area's elements, `notes.<element>`. A marker carries the place of its row.
enum MacNotesIdentifiers {

    static let page = "notes.page"
    static let title = "notes.title"
    static let meta = "notes.meta"
    static let editor = "notes.editor"
    static let below = "notes.below"
    static let formatBar = "notes.formatBar"
    static let slashMenu = "notes.slashMenu"
    static let linkAddress = "notes.link.address"
    static let linkSave = "notes.link.save"
    static let linkRemove = "notes.link.remove"
    static let handle = "notes.handle"
    static let add = "notes.add"
    static let problemDismiss = "notes.problem.dismiss"

    static func fold(_ index: Int) -> String { "notes.fold.\(index)" }
    static func box(_ index: Int) -> String { "notes.box.\(index)" }
    static func page(_ index: Int) -> String { "notes.page.\(index)" }
    static func emptyToggle(_ index: Int) -> String { "notes.emptyToggle.\(index)" }
    static func format(_ name: String) -> String { "notes.format.\(name)" }
    static func slashItem(_ index: Int) -> String { "notes.slash.\(index)" }
}
