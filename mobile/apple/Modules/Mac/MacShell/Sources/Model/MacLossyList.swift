/// A stored list whose elements an older or a newer build may not read: the ones it cannot read are left out, and are
/// gone once the list is saved again.
struct MacLossyList<Element: Codable>: Codable {

    // MARK: - Properties
    /// Every element as it was read, in its place, nil for one this build cannot read: an index into the stored list is
    /// counted by it.
    let elements: [Element?]
    var values: [Element] { elements.compactMap(\.self) }

    // MARK: - Init
    init(values: [Element]) {
        elements = values
    }

    // MARK: - Codable
    init(from decoder: any Decoder) throws {
        elements = try decoder.singleValueContainer().decode([Lossy].self).map(\.value)
    }

    func encode(to encoder: any Encoder) throws {
        var container = encoder.singleValueContainer()
        try container.encode(values)
    }

    private struct Lossy: Decodable {

        let value: Element?

        init(from decoder: any Decoder) throws {
            value = try? Element(from: decoder)
        }
    }
}
