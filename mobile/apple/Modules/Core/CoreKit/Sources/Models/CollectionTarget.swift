/// Which collection a screen shows: a database, named by its canonical key (or, for a database a person created, by
/// its id), and the items of it that belong. Projects, People, Companies, Events and Files are one screen over
/// different targets.
public enum CollectionTarget: Equatable, Sendable, Hashable, Codable {

    /// Every item of the database. `ownerModuleId` is the module that owns it when the caller knows it without reading
    /// the schema, as the overview row that opens a database by its id does: it tells the screen which app module's
    /// switch it leaves for even when the app module is switched off before the schema read answers.
    case whole(databaseKey: String?, databaseId: String?, ownerModuleId: String? = nil)
    /// The items whose relation `relationKey` holds the item `itemId` (the files of a project). For a project,
    /// `includeSubprojects` adds the items of the projects below it; it is set only when `itemId` is a project.
    case ofItem(databaseKey: String, relationKey: String, itemId: String, includeSubprojects: Bool = false)
    /// The items a filter selects, such as the filter of an item's related collection. `subtreeOf` is the project
    /// whose subprojects' items the filter holds too, when it is such a related collection of a project, and
    /// `relatedTo` the item whose related collection it is, when the caller knows it.
    case matching(
        databaseKey: String?,
        databaseId: String?,
        filterJson: String,
        subtreeOf: String? = nil,
        relatedTo: String? = nil
    )
}
