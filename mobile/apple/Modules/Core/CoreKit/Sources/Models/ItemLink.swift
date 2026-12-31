import Foundation

/// The address `alldots://items/<id>` that a mention, a reply and the text of a page use for an item.
public enum ItemLink {

    public static func url(itemId: String) -> URL? {
        URL(string: "alldots://items/\(itemId)")
    }

    /// Nil for the address of anything else. The text holding a link can be anyone's and the id goes into the path of
    /// a request, so only the characters of an id pass.
    public static func itemId(of url: URL) -> String? {
        guard url.scheme?.lowercased() == "alldots", url.host() == "items", url.pathComponents.count == 2,
              url.lastPathComponent.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_") })
        else { return nil }
        return url.lastPathComponent
    }
}
