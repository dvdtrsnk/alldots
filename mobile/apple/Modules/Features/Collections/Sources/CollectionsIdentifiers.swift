/// Accessibility identifiers of the Collections feature's elements.
enum CollectionsIdentifiers {

    // MARK: - Space
    /// The line that says the member can only read the space.
    static let readOnlyNotice = "space.readOnly"

    // MARK: - Collection
    static let searchButton = "collection.search"
    static let searchField = "collection.searchField"
    static let closeSearch = "collection.closeSearch"
    static let collectionScreen = "collection.screen"
    /// Followed by the item id, e.g. `collection.row.p1`.
    static let rowPrefix = "collection.row."
    static let filterButton = "collection.filter"
    static let filterMenu = "collection.filterMenu"
    static let filterSheet = "collection.filterSheet"
    static let layoutMenu = "collection.layoutMenu"
    static let addButton = "collection.add"
    static let newItemField = "collection.newItemField"
    static let newItemSheet = "collection.newItemSheet"
    static let newItemSave = "collection.newItemSave"
    static let loadMore = "collection.loadMore"
    /// Followed by the section's id (its kind and key), e.g. `collection.section.option-client`.
    static let sectionPrefix = "collection.section."
    static let areaSheet = "collection.area.sheet"
    static let areaCancel = "collection.area.cancel"
    static let areaDone = "collection.area.done"
    static let areaName = "collection.area.name"
    /// Followed by the colour's key, e.g. `collection.area.color.red`.
    static let areaColorPrefix = "collection.area.color."
    /// Followed by the SF Symbol's name, e.g. `collection.area.icon.house.fill`.
    static let areaIconPrefix = "collection.area.icon."
    static let areaEmojiButton = "collection.area.emojiButton"
    static let areaEmojiField = "collection.area.emojiField"

    // MARK: - Project tree
    /// Followed by the project id, e.g. `collection.tree.toggle.p1`: opens or closes the projects under a project.
    static let treeTogglePrefix = "collection.tree.toggle."
    /// The zone a dragged project is dropped on to leave its parent.
    static let treeTopLevel = "collection.tree.topLevel"
    /// Followed by the project id: the row's "Move under..." action.
    static let treeMoveUnderPrefix = "collection.tree.moveUnder."
    /// Followed by the project id: the row's action that puts the project at the top level.
    static let treeTopLevelActionPrefix = "collection.tree.topLevelAction."
    static let movePickerSheet = "collection.movePicker"
    static let movePickerCancel = "collection.movePicker.cancel"
    static let movePickerTopLevel = "collection.movePicker.topLevel"
    /// Followed by the project id, e.g. `collection.movePicker.candidate.p1`.
    static let movePickerCandidatePrefix = "collection.movePicker.candidate."

    // MARK: - Item
    static let itemScreen = "item.screen"
    static let itemTitle = "item.title"
    /// Followed by the property key, e.g. `item.field.status`.
    static let fieldPrefix = "item.field."
    /// Followed by the property key.
    static let originPrefix = "item.origin."
    static let pickerSheet = "item.picker"
    /// Followed by the property key, e.g. `item.members.assignee`: the value that opens the member picker.
    static let memberPickerButtonPrefix = "item.members."
    /// The line of an item of a space that names who created it.
    static let createdByRow = "item.createdBy"
    /// The line of an item of a space that names who last changed it.
    static let lastChangedByRow = "item.lastChangedBy"
    /// Followed by the target's id, e.g. `item.picker.candidate.p1`.
    static let pickerCandidatePrefix = "item.picker.candidate."
    static let previewSheet = "item.preview"
    static let pageEditor = "item.pageEditor"
    static let pageEditorSheet = "item.pageEditor.sheet"
    static let pageEditorText = "item.pageEditor.text"
    static let pageEditorSave = "item.pageEditor.save"
    static let deleteButton = "item.delete"
    static let deleteConfirm = "item.delete.confirm"
    static let closeItem = "item.close"
    static let mediaStatus = "item.media.status"
    static let mediaRating = "item.media.rating"
    /// Followed by the database id.
    static let relatedPrefix = "item.related."
    static let projectShare = "project.share"
    static let projectSettings = "project.settings"
    /// Followed by the status key, e.g. `project.settings.status.done`: one of the statuses the settings offer.
    static let projectStatusPrefix = "project.settings.status."
    static let projectSettingsDone = "project.settings.done"
    static let projectMailSignals = "project.settings.mailSignals"
    /// The line of a nested project that names its parent and opens it.
    static let projectParent = "project.parent"
    static let projectSubprojects = "project.subprojects"
    /// The heading of the tasks of a project, which opens them.
    static let projectTasks = "project.tasks"
    /// The heading of the owner's mail linked to a project of a space, which opens it.
    static let projectLinkedMail = "project.linkedMail"
    static let sharedRecordLine = "record.shared"
    /// Followed by the project id.
    static let recordTakeOutPrefix = "record.takeOut."
    static let returnedPagePrefix = "people.returned."
    static let projectRelated = "project.related"
    static let projectSharedLine = "project.sharedLine"
    static let projectPersonalLinks = "project.personalLinks"
    static let personalLinkGroupPrefix = "project.links."
    static let personalLinkPrefix = "project.link."
    static let unavailableProjects = "collection.unavailableProjects"
    /// The entry to Semp's settings in the project, in the project's settings.
    static let projectAgent = "project.settings.agent"
    /// Followed by the subproject's id, e.g. `project.subproject.p2`.
    static let subprojectPrefix = "project.subproject."
    /// The switch that counts only the project's own items, not its subprojects'.
    static let projectOnlyThis = "project.onlyThis"
    /// Followed by the item's id: the chip that names the subproject an item of a project's list comes from.
    static let subprojectChipPrefix = "collection.subproject."
    /// The button that closes the alert that says why a project was not moved.
    static let treeRefusalDismiss = "collection.tree.refusal.dismiss"
    static let closeOfferConfirm = "project.closeOffer.confirm"
    static let closeOfferDismiss = "project.closeOffer.dismiss"
    static let projectSettingsTags = "project.settings.tags"
    static let projectTagsSheet = "project.settings.tags.sheet"
    static let projectTagsCancel = "project.settings.tags.cancel"
    static let projectTagsDone = "project.settings.tags.done"
    static let projectSettingsNewTag = "project.settings.tags.new"
    /// Followed by the tag's key, e.g. `project.settings.tags.chip.client`.
    static let projectTagChipPrefix = "project.settings.tags.chip."
    static let projectTagName = "project.settings.tag.name"
    static let projectTagRename = "project.settings.tag.rename"
    static let projectTagDelete = "project.settings.tag.delete"
    static let projectTagDeleteConfirm = "project.settings.tag.delete.confirm"
}
