/// Which mode the Vim mode is in over a text.
public enum MacVimMode: Equatable, Sendable {

    case normal, insert, replace, visual, visualLine

    public var isVisual: Bool { self == .visual || self == .visualLine }
    public var isTyping: Bool { self == .insert || self == .replace }
}

/// A way out of a text or across the screen.
public enum MacVimDirection: Equatable, Sendable {

    // `up` is what the direction is called.
    // swiftlint:disable:next identifier_name
    case up, down, left, right
}

/// What became of a key.
public enum MacVimOutcome: Equatable, Sendable {

    case handled
    /// The text view takes the key itself.
    case passThrough
    /// The cursor leaves the text: upward or downward past its first or last line, or with Escape.
    case leave(MacVimDirection?)
}

/// What the mode tells under its badge.
public enum MacVimMessage: Equatable, Sendable {

    case markNotSet
    case patternNotFound(String)
    case notACommand(String)
    case substitutions(Int)
}
