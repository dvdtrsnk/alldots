import SwiftUI

// MARK: - Camera
extension View {

    /// Shows the system camera full screen while `isPresented` on iOS and hands the photo taken to `onPhoto` as JPEG
    /// data. A Mac takes photos through Continuity Camera instead, so there it shows nothing.
    public func cameraCapture(
        isPresented: Binding<Bool>,
        onPhoto: @escaping @MainActor (Data) -> Void
    ) -> some View {
        #if os(iOS)
            fullScreenCover(isPresented: isPresented) {
                CameraPicker(
                    onPhoto: { data in
                        isPresented.wrappedValue = false
                        onPhoto(data)
                    },
                    onCancel: { isPresented.wrappedValue = false }
                )
                .ignoresSafeArea()
            }
        #else
            self
        #endif
    }
}
