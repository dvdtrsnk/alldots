import SwiftUI

/// The people of a shared project as round badges with their initials: the first two, then how many others there are.
public struct PersonInitials: View {

    // MARK: - Dependencies
    private let names: [String]
    @ScaledMetric private var size: CGFloat

    // MARK: - Init
    public init(names: [String], size: CGFloat = 22) {
        self.names = names
        _size = ScaledMetric(wrappedValue: size, relativeTo: .caption)
    }

    // MARK: - Body
    public var body: some View {
        if !names.isEmpty {
            HStack(spacing: 2) {
                ForEach(Array(Self.badges(of: names).enumerated()), id: \.offset) { _, badge in
                    Text(verbatim: badge)
                        .font(.system(size: size * 0.4, weight: .semibold))
                        .foregroundStyle(.primary)
                        .frame(width: size, height: size)
                        .background(Theme.Colors.secondaryText.opacity(Theme.Opacity.selectedFill), in: Circle())
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: names.formatted(.list(type: .and))))
        }
    }
}

// MARK: - Initials
extension PersonInitials {

    /// The first letters of the first two words of a name, upper case; of an email address the words before the `@`.
    /// `?` for a name with no word.
    public static func initials(of name: String) -> String {
        let shown = name.prefix { $0 != "@" }
        let words = shown.split { !$0.isLetter && !$0.isNumber }
        let letters = words.prefix(2).compactMap(\.first).map(String.init).joined()
        return letters.isEmpty ? "?" : letters.uppercased()
    }

    /// What the badges read, in order.
    static func badges(of names: [String]) -> [String] {
        let shown = names.prefix(2).map(initials(of:))
        let others = names.count - shown.count
        return others > 0 ? shown + ["+\(others)"] : shown
    }
}

// MARK: - Preview
#Preview {
    PersonInitials(names: ["Jana Nováková", "petr.svoboda@example.cz", "Eva", "Karel Malý"])
        .padding()
}
