/// Accessibility identifiers of the area's elements, `collections.<element>`.
enum MacCollectionsIdentifiers {

    // MARK: - Elements
    static let page = "collections.page"
    static let table = "collections.table"
    static let gallery = "collections.gallery"
    static let board = "collections.board"
    static let search = "collections.search"
    static let searchField = "collections.searchField"
    static let layoutMenu = "collections.layout"
    static let sortMenu = "collections.sort"
    static let columnsButton = "collections.columns"
    static let filter = "collections.filter"
    static let filterPanel = "collections.filter.panel"
    static let filterClear = "collections.filter.clear"
    static let add = "collections.add"
    static let newItemField = "collections.newItem.name"
    static let newItemSave = "collections.newItem.create"
    static let newRow = "collections.newRow"
    static let selectionBar = "collections.selection"
    static let selectionDelete = "collections.selection.delete"
    static let topLevelZone = "collections.topLevel"
    static let deleteConfirm = "collections.delete.confirm"
    static let unavailable = "collections.unavailable"
    static let personal = "collections.personal"
    /// Followed by the database key, or the database id of one without a key.
    static let personalPrefix = "collections.personal."
    static let closeOfferConfirm = "collections.closeOffer.confirm"
    static let areaPanel = "collections.area"
    static let areaName = "collections.area.name"
    static let areaSave = "collections.area.save"
    static let movePicker = "collections.movePicker"
    static let moveTopLevel = "collections.movePicker.topLevel"
    static let cellEditor = "collections.cellEditor"
    static let editorText = "collections.editor.text"
    static let editorSearch = "collections.editor.search"
    static let editorCreate = "collections.editor.create"
    static let editorClear = "collections.editor.clear"
    static let editorToday = "collections.editor.today"
    static let renameField = "collections.editor.rename"
    static let originRetake = "collections.origin.retake"
    static let originUnlink = "collections.origin.unlink"
    static let itemPage = "collections.item"
    static let itemTitle = "collections.item.title"
    static let itemPhoto = "collections.item.photo"
    static let itemNotes = "collections.item.notes"
    static let moreProperties = "collections.item.moreProperties"
    static let mediaStatus = "collections.item.media.status"
    static let mediaRating = "collections.item.media.rating"
    static let filePanel = "collections.item.file"
    static let fileEnlarge = "collections.item.file.enlarge"
    static let fileSave = "collections.item.file.save"
    static let projectPin = "collections.project.pin"
    static let projectShare = "collections.project.share"
    static let projectAgent = "collections.project.agent"
    static let subprojects = "collections.project.subprojects"
    static let subprojectAdd = "collections.project.subprojects.add"
    static let onlyThisProject = "collections.project.onlyThis"
    static let newProjectPanel = "collections.newProject"
    static let newProjectField = "collections.newProject.name"
    static let newProjectSave = "collections.newProject.create"

    // MARK: - Prefixes
    /// Followed by the item id.
    static let rowPrefix = "collections.row."
    /// Followed by the item id.
    static let titlePrefix = "collections.title."
    /// Followed by the item id.
    static let openPrefix = "collections.open."
    /// Followed by the item id.
    static let selectPrefix = "collections.select."
    /// Followed by the project id.
    static let togglePrefix = "collections.toggle."
    /// Followed by the item id, a dot and the property key.
    static let cellPrefix = "collections.cell."
    /// Followed by the property key.
    static let columnPrefix = "collections.column."
    /// Followed by the property key.
    static let columnTogglePrefix = "collections.columnToggle."
    /// Followed by the section id.
    static let sectionPrefix = "collections.section."
    /// Followed by the section id.
    static let sectionAddPrefix = "collections.sectionAdd."
    /// Followed by the section id.
    static let sectionEditPrefix = "collections.sectionEdit."
    /// Followed by the key of the value.
    static let boardColumnPrefix = "collections.boardColumn."
    /// Followed by the key of the filter.
    static let quickFilterPrefix = "collections.quickFilter."
    /// Followed by the property key, a dot and the value.
    static let filterOptionPrefix = "collections.filterOption."
    /// Followed by the key of the colour.
    static let areaColorPrefix = "collections.area.color."
    /// Followed by the name of the symbol.
    static let areaIconPrefix = "collections.area.icon."
    /// Followed by the project id.
    static let moveCandidatePrefix = "collections.movePicker.candidate."
    /// Followed by the property key.
    static let editorPrefix = "collections.editor."
    /// Followed by the key of the choice.
    static let editorOptionPrefix = "collections.editor.option."
    /// Followed by the day.
    static let editorDayPrefix = "collections.editor.day."
    /// Followed by the item id.
    static let editorCandidatePrefix = "collections.editor.candidate."
    /// Followed by the item id.
    static let editorRemovePrefix = "collections.editor.remove."
    /// Followed by the property key.
    static let fieldPrefix = "collections.item.field."
    /// Followed by the property key.
    static let valuePrefix = "collections.item.value."
    /// Followed by the property key.
    static let originPrefix = "collections.item.origin."
    /// Followed by the item id.
    static let targetPrefix = "collections.item.target."
    /// Followed by the database key.
    static let relatedPrefix = "collections.item.related."
    /// Followed by the project id.
    static let subprojectPrefix = "collections.project.subproject."
    static let returnedPagePrefix = "people.returned."
    static let sharedRecordLine = "record.shared"
    /// Followed by the project id.
    static let recordTakeOutPrefix = "record.takeOut."
    static let recordTakeOutConfirm = "record.takeOut.confirm"
}
