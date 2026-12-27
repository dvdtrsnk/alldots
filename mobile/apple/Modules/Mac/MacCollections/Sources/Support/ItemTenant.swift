/// The tenant a link to an item opens in. `page` is the tenant of what holds the link: a page or a row of a list.
///
/// A project always says its own, so `nil` is a personal project, such as the parent of a shared one. A person, a file
/// or anything else in the tenant of the holder says none.
func itemTenant(_ spaceId: String?, databaseKey: String?, in page: String?) -> String? {
    databaseKey == DatabaseKey.projects ? spaceId : spaceId ?? page
}
