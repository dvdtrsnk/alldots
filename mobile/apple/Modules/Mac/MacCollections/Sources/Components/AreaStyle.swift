import SwiftUI

/// What a person can pick for an area of the projects: twelve colours and the symbols the reminders' list sheet
/// offers, besides an emoji of their own.
enum AreaStyle {

    /// A colour as the sheet offers it: the key names it for accessibility, the hex is what the server stores.
    struct Swatch: Identifiable, Equatable {
        let key: String
        let hex: String
        var id: String { key }
    }

    static let swatches: [Swatch] = [
        Swatch(key: "red", hex: "#EB4D3D"),
        Swatch(key: "orange", hex: "#F09A37"),
        Swatch(key: "yellow", hex: "#F6CC45"),
        Swatch(key: "green", hex: "#5BC866"),
        Swatch(key: "lightBlue", hex: "#69A9EC"),
        Swatch(key: "blue", hex: "#3478F6"),
        Swatch(key: "indigo", hex: "#5856D6"),
        Swatch(key: "pink", hex: "#D94F6D"),
        Swatch(key: "purple", hex: "#B57ED8"),
        Swatch(key: "brown", hex: "#9A8466"),
        Swatch(key: "graphite", hex: "#5E6672"),
        Swatch(key: "rose", hex: "#CFA69E")
    ]

    /// The colour a new area starts with in the sheet when it has none.
    static let defaultHex = "#EB4D3D"

    /// The SF Symbols of the picker, in the order of the system's reminders list sheet.
    static let symbols: [String] = [
        "list.bullet", "bookmark.fill", "pin.fill", "gift.fill", "birthday.cake.fill",
        "graduationcap.fill", "backpack.fill", "pencil.and.ruler.fill", "doc.fill", "book.fill", "wallet.bifold.fill",
        "creditcard.fill", "banknote.fill", "dumbbell.fill", "figure.run", "fork.knife", "wineglass.fill",
        "pills.fill", "stethoscope", "chair.lounge.fill", "house.fill", "building.fill", "building.columns.fill",
        "tent.fill", "display", "music.note", "desktopcomputer", "gamecontroller.fill", "headphones",
        "leaf.fill", "carrot.fill", "figure.stand", "figure.2", "figure.2.and.child.holdinghands", "pawprint.fill"
    ]

    /// A short choice of emoji under the emoji field, for a person who would rather tap than type.
    static let emojis: [String] = [
        "🏠", "🏡", "🏢", "🏫", "🏥", "🛒", "💼", "💰", "💳", "📚", "🎓", "✏️",
        "🧘", "🏃", "🏋️", "🚴", "⚽️", "🎮", "🎧", "🎬", "🎨", "🎸", "✈️", "🚗",
        "🍽️", "☕️", "🍷", "🥕", "🌱", "🌳", "🐶", "🐱", "🦁", "👨‍👩‍👧", "❤️", "⭐️"
    ]

    /// Whether `icon` is the name of an SF Symbol rather than an emoji: the names are lower-case ASCII with dots.
    static func isSymbol(_ icon: String) -> Bool {
        !icon.isEmpty && icon.allSatisfy { $0.isASCII && ($0.isLowercase || $0.isNumber || $0 == ".") }
    }

    /// The first emoji in `text`, or nil when it holds none.
    static func firstEmoji(in text: String) -> String? {
        text.first { character in
            !character.isASCII && character.unicodeScalars.contains { $0.properties.isEmoji }
        }.map(String.init)
    }
}
