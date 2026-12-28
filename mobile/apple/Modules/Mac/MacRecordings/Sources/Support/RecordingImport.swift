import DesignSystem
import MacKit
import SwiftUI

// MARK: - Import
extension View {

    /// Takes an audio or a video file, picked in the panel or dropped on this page.
    func recordingImport(
        isPresented: Binding<Bool>,
        isEnabled: Bool,
        handle: @escaping @MainActor (URL) -> Void
    ) -> some View {
        modifier(RecordingImport(isPresented: isPresented, isEnabled: isEnabled, handle: handle))
    }
}

private struct RecordingImport: ViewModifier {

    @Binding var isPresented: Bool
    let isEnabled: Bool
    let handle: @MainActor (URL) -> Void
    @State private var isTargeted = false

    func body(content: Content) -> some View {
        content
            .fileImporter(isPresented: $isPresented, allowedContentTypes: [.audio, .movie]) { result in
                if case .success(let url) = result { handle(url) }
            }
            .overlay {
                if isTargeted {
                    RoundedRectangle(cornerRadius: MacMetrics.Radius.medium)
                        .strokeBorder(Theme.Colors.appAccent, lineWidth: 2)
                        .padding(6)
                        .allowsHitTesting(false)
                }
            }
            .dropDestination(for: URL.self) { urls, _ in
                guard isEnabled, let url = urls.first(where: \.isFileURL) else { return false }
                handle(url)
                return true
            } isTargeted: { isTargeted = $0 && isEnabled }
    }
}
