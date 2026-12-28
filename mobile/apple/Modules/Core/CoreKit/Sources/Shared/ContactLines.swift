internal import SharedSDK

/// How the text of a person's addresses or numbers is split, the same way as where invitees are searched.
public enum ContactLines {

    /// The addresses or numbers in `text`, the value of the property `propertyKey`; nil for a property that holds no
    /// such list.
    public static func read(propertyKey: String, text: String) -> [String]? {
        SharedSDK.ContactValuesKt.contactLines(propertyKey: propertyKey, text: text)
    }
}
