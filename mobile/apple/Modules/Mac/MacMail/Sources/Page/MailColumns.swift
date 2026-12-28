import CoreGraphics

/// How wide the columns of the mail are in the width there is. The conversation keeps a readable width; the folders
/// give way first and the list after them, so that a narrow place shows the list or the conversation alone.
struct MailColumns: Equatable {

    // MARK: - Limits
    static let folderRange: ClosedRange<CGFloat> = 170...300
    static let folderDefault: CGFloat = 214
    static let listRange: ClosedRange<CGFloat> = 270...480
    static let listDefault: CGFloat = 330
    static let conversationMinimum: CGFloat = 380

    // MARK: - Properties
    /// nil when the folders have no column; they then open over the list.
    let folders: CGFloat?
    /// nil when the list and the conversation take turns.
    let list: CGFloat?

    // MARK: - Init
    /// `folderWidth` and `listWidth` are what the person dragged the columns to.
    init(width: CGFloat, showsFolders: Bool, folderWidth: CGFloat, listWidth: CGFloat) {
        let least = Self.listRange.lowerBound + Self.conversationMinimum
        guard width >= least else {
            folders = nil
            list = nil
            return
        }
        let fitsFolders = showsFolders && width >= least + Self.folderRange.lowerBound
        let folders = fitsFolders ? min(folderWidth.clamped(to: Self.folderRange), width - least) : nil
        self.folders = folders
        list = min(listWidth.clamped(to: Self.listRange), width - (folders ?? 0) - Self.conversationMinimum)
    }

    /// Whether `width` has room for a column of folders at all.
    static func fitsFolders(_ width: CGFloat) -> Bool {
        width >= folderRange.lowerBound + listRange.lowerBound + conversationMinimum
    }
}

// MARK: - Clamping
extension CGFloat {

    func clamped(to range: ClosedRange<CGFloat>) -> CGFloat {
        Swift.min(Swift.max(self, range.lowerBound), range.upperBound)
    }
}
