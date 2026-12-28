import CoreKit
import Foundation

/// The lines of an item of a space that say who created it and who last changed it.
struct AttributionLines: Equatable {

    // MARK: - Line
    struct Line: Equatable {

        enum Kind: Equatable {
            case createdBy
            case lastChangedBy
        }

        let kind: Kind
        /// The whole sentence, "Created by Anna", with the name marked when the member left the space.
        let text: String
    }

    // MARK: - Properties
    let lines: [Line]

    // MARK: - Init
    /// The lines `attribution` has: one for each member it names, none for a personal item (`inSpace` false) or
    /// an attribution nobody holds.
    init(_ attribution: Attribution?, inSpace: Bool, format: FieldFormat = FieldFormat()) {
        guard inSpace, let attribution else {
            lines = []
            return
        }
        lines = [
            attribution.createdBy.map { Line(kind: .createdBy, text: format.attribution(.createdBy, $0)) },
            attribution.lastChangedBy.map { Line(kind: .lastChangedBy, text: format.attribution(.lastChangedBy, $0)) }
        ].compactMap { $0 }
    }

    init(_ state: ItemState, format: FieldFormat = FieldFormat()) {
        self.init(state.attribution, inSpace: state.inSpace, format: format)
    }
}
