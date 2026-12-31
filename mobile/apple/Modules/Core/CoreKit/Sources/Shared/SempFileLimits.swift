@preconcurrency internal import SharedSDK

/// The limits of the files of a message.
public enum SempFileLimits {

    /// One byte past what a chat takes: a picked file is read no further and still refused as too large.
    public static let readLimit = Int(SharedSDK.SEMP_FILE_READ_LIMIT)
}
