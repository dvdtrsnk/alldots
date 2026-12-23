import CoreKit
import DesignSystem
import SwiftUI

/// The round button of a sign-in provider with its mark alone. All three follow what Apple's guidelines ask of a
/// logo-only Sign in with Apple button: as wide as tall, a white circle with a black mark in light appearance and a
/// black circle with a white mark in dark appearance, and none larger than Apple's.
struct ProviderFace: View {

    // MARK: - Dependencies
    let provider: LoginProvider
    @Environment(\.colorScheme)
    private var colorScheme

    // MARK: - Body
    var body: some View {
        mark
            .foregroundStyle(isDark ? .white : .black)
            .frame(width: Self.side, height: Self.side)
            .background(isDark ? .black : .white)
            .clipShape(Circle())
            .overlay { Circle().strokeBorder(rim, lineWidth: 1) }
            .shadow(color: .black.opacity(isDark ? 0 : 0.08), radius: 10, y: 4)
            .contentShape(Circle())
    }
}

// MARK: - Subviews
private extension ProviderFace {

    @ViewBuilder var mark: some View {
        switch provider {
        case .apple:
            // Apple's own artwork, unchanged: a button of 44 points in a canvas of 56, so the circle masks its margin.
            Image(decorative: "LoginApple", bundle: .module)
                .resizable()
                .frame(width: Self.side * 56 / 44, height: Self.side * 56 / 44)
        case .google:
            Image(decorative: "LoginGoogle", bundle: .module)
                .resizable()
                .frame(width: Self.markSide, height: Self.markSide)
        case .microsoft:
            Grid(horizontalSpacing: 2, verticalSpacing: 2) {
                GridRow { Rectangle(); Rectangle() }
                GridRow { Rectangle(); Rectangle() }
            }
            .frame(width: Self.markSide, height: Self.markSide)
        }
    }

    var rim: LinearGradient {
        LinearGradient(
            colors: isDark
                ? [.white.opacity(0.32), .white.opacity(0.12)]
                : [.black.opacity(0.04), .black.opacity(0.08)],
            startPoint: .top,
            endPoint: .bottom
        )
    }

    var isDark: Bool { colorScheme == .dark }

    static let side: CGFloat = 60
    static let markSide: CGFloat = 21
}

// MARK: - Preview
#Preview("Light") {
    HStack { ForEach(LoginProvider.allCases, id: \.self) { ProviderFace(provider: $0) } }
        .padding()
        .environment(\.colorScheme, .light)
}

#Preview("Dark") {
    HStack { ForEach(LoginProvider.allCases, id: \.self) { ProviderFace(provider: $0) } }
        .padding()
        .background(.black)
        .environment(\.colorScheme, .dark)
}
