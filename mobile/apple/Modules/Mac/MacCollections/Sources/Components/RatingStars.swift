import SwiftUI

/// Five stars, as many filled as the rating. With `change` a click on a star rates and a click on the star of the
/// current rating clears it.
struct RatingStars: View {

    // MARK: - Properties
    static let maximum = 5
    static let propertyKey = "rating"

    // MARK: - Dependencies
    let rating: Int
    var size: CGFloat = 11
    var change: ((Int?) -> Void)?

    // MARK: - State
    @State private var hovered: Int?

    // MARK: - Body
    var body: some View {
        HStack(spacing: 0) {
            ForEach(1...Self.maximum, id: \.self) { star in
                let isFilled = star <= (hovered ?? rating)
                Image(systemName: isFilled ? "star.fill" : "star")
                    .font(.system(size: size))
                    .foregroundStyle(isFilled ? AnyShapeStyle(Color.orange) : AnyShapeStyle(.tertiary))
                    // Without a gap between two stars that a click would fall into.
                    .padding(.horizontal, change == nil ? 0.5 : 1.5)
                    .contentShape(.rect)
                    .onTapGesture { change?(star == rating ? nil : star) }
                    .onHover { if change != nil { hovered = $0 ? star : nil } }
            }
        }
        .allowsHitTesting(change != nil)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: Self.label(rating)))
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment: change?(min(rating + 1, Self.maximum))
            case .decrement: change?(rating > 1 ? rating - 1 : nil)
            @unknown default: break
            }
        }
    }

    // MARK: - Words
    /// "4 of 5 stars".
    static func label(_ rating: Int) -> String {
        String(format: String(localized: "collection.rating", bundle: .module), locale: .current, rating, maximum)
    }

    /// The stars a stored number stands for; nil for none, and for a number that is no rating.
    static func rating(of number: Double) -> Int? {
        Int(exactly: number.rounded()).flatMap { (1...maximum).contains($0) ? $0 : nil }
    }
}
