#if os(iOS)
import SwiftUI

/// The system camera (`UIImagePickerController`), which SwiftUI has no view for, iOS only, with UIKit reached through
/// `import SwiftUI`.
public struct CameraPicker: UIViewControllerRepresentable {

    // MARK: - Shared
    /// Whether this device can take a photo (never the simulator).
    @MainActor public static var isSupported: Bool {
        UIImagePickerController.isSourceTypeAvailable(.camera)
    }

    // MARK: - Dependencies
    private let onPhoto: @MainActor (Data) -> Void
    private let onCancel: @MainActor () -> Void

    // MARK: - Init
    public init(onPhoto: @escaping @MainActor (Data) -> Void, onCancel: @escaping @MainActor () -> Void) {
        self.onPhoto = onPhoto
        self.onCancel = onCancel
    }

    // MARK: - Methods
    public func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    public func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}

    public func makeCoordinator() -> Coordinator {
        Coordinator(onPhoto: onPhoto, onCancel: onCancel)
    }
}

// MARK: - Coordinator
extension CameraPicker {

    public final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {

        // MARK: - Dependencies
        private let onPhoto: @MainActor (Data) -> Void
        private let onCancel: @MainActor () -> Void

        // MARK: - Init
        init(onPhoto: @escaping @MainActor (Data) -> Void, onCancel: @escaping @MainActor () -> Void) {
            self.onPhoto = onPhoto
            self.onCancel = onCancel
        }

        // MARK: - Methods
        public func imagePickerController(
            _ picker: UIImagePickerController,
            didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            guard let image = info[.originalImage] as? UIImage,
                  let data = image.jpegData(compressionQuality: 0.9)
            else { return onCancel() }
            onPhoto(data)
        }

        public func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
            onCancel()
        }
    }
}
#endif
