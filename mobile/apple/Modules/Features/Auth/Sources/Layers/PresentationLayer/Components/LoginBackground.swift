import DesignSystem
import SwiftUI

/// The page behind the sign-in form: the blue and gold of the app's logo as a haze over the top of the screen, which
/// fades into the colour of the app's paper below, all under a fine grain that is strongest at the top.
struct LoginBackground: View {

    // MARK: - Body
    var body: some View {
        MeshGradient(
            width: 3,
            height: 4,
            points: [
                [0, 0], [0.5, 0], [1, 0],
                [0, 0.24], [0.56, 0.2], [1, 0.26],
                [0, 0.52], [0.46, 0.5], [1, 0.54],
                [0, 1], [0.5, 1], [1, 1]
            ],
            colors: Self.colors
        )
        .overlay { PaperGrain() }
        .ignoresSafeArea()
        .accessibilityHidden(true)
    }

    /// Three columns, from the top row to the bottom one, which is the colour of the paper.
    private static let colors: [Color] = [
        Color(light: 0x8FB2D3, dark: 0x1D466C),
        Color(light: 0xC3CFD6, dark: 0x25323F),
        Color(light: 0xE9CF9C, dark: 0x5A4524),
        Color(light: 0xA9C4DD, dark: 0x173551),
        Color(light: 0xDCDFDC, dark: 0x1B222A),
        Color(light: 0xEBD9B6, dark: 0x3A2F1D),
        Color(light: 0xE3EAF0, dark: 0x0F161D),
        Color(light: 0xF1F1EE, dark: 0x0F1215),
        Color(light: 0xF5EFE3, dark: 0x15130F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F),
        Color(light: 0xF9F8F5, dark: 0x0C0D0F)
    ]
}

// MARK: - Preview
#Preview("Light") {
    LoginBackground().environment(\.colorScheme, .light)
}

#Preview("Dark") {
    LoginBackground().environment(\.colorScheme, .dark)
}
