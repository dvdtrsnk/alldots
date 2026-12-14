import SwiftUI

/// A small label at the top of the window that says this build talks to its thread's preview backend, so that the app
/// is never taken for the real one.
struct PreviewBanner: View {

    // MARK: - Dependencies
    @ObservedObject var support: PreviewSupport
    @State private var showsLog = false

    // MARK: - Body
    var body: some View {
        if let text = support.bannerText {
            VStack(spacing: 2) {
                Button { showsLog = true } label: {
                    Text(verbatim: text)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(.black)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 2)
                        .background(Color.orange, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(AppIdentifiers.previewBanner)
                if let status = support.signInStatus {
                    Text(verbatim: status)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 6)
                        .background(Color.black.opacity(0.7), in: Capsule())
                        .allowsHitTesting(false)
                }
            }
            .sheet(isPresented: $showsLog) { PreviewLogView(log: support.log) }
        }
    }
}

// MARK: - Preview
#Preview("Banner") {
    PreviewBanner(
        support: PreviewSupport(
            configuration: .init(
                serverURL: "https://mini.example.ts.net:44100",
                label: "T12",
                iteration: 3,
                email: "preview@alldots.test",
                password: "secret"
            ),
            answers: { _ in true }
        )
    )
}
