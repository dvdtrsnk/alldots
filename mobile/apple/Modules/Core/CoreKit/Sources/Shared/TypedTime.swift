internal import SharedSDK

/// Reads a time of day the way people type one, the same for every field of a time.
public enum TypedTime {

    /// `HH:mm` of `text`, or nil when it names no time of day.
    public static func parse(_ text: String) -> String? { SharedSDK.TimeValuesKt.typedTime(text: text) }
}
