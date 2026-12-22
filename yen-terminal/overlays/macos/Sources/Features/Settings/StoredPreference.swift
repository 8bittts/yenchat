import Foundation

/// One preference kept in UserDefaults, declared once: its key and how its
/// value moves between a field of `State` and the defaults database.
struct StoredPreference<State> {
    let key: String
    /// The field of `State` this preference fills.
    let field: PartialKeyPath<State>
    /// The value `registeredDefaults` carries for the key; nil when the reader
    /// supplies the default itself.
    let registeredDefault: Any?
    /// Reads the stored value into the field.
    let read: (UserDefaults, inout State) -> Void
    /// Writes the field's value under `key`.
    let write: (State, UserDefaults) -> Void

    /// - Parameters:
    ///   - read: The stored value, already normalized, or the default when none is stored.
    ///   - stored: The property-list form of a value.
    init<Value>(
        _ key: String,
        _ field: WritableKeyPath<State, Value>,
        registeredDefault: Any? = nil,
        read: @escaping (UserDefaults) -> Value,
        stored: @escaping (Value) -> Any
    ) {
        self.key = key
        self.field = field
        self.registeredDefault = registeredDefault
        self.read = { defaults, state in state[keyPath: field] = read(defaults) }
        self.write = { state, defaults in defaults.set(stored(state[keyPath: field]), forKey: key) }
    }

    /// An on or off choice.
    init(_ key: String, _ field: WritableKeyPath<State, Bool>, default fallback: Bool) {
        self.init(
            key, field, registeredDefault: fallback,
            read: { $0.object(forKey: key) == nil ? fallback : $0.bool(forKey: key) }, stored: { $0 }
        )
    }

    /// One of a set of named choices. An unknown name reads as the default.
    init<Choice: RawRepresentable<String>>(
        _ key: String, _ field: WritableKeyPath<State, Choice>, default fallback: Choice
    ) {
        self.init(
            key, field, registeredDefault: fallback.rawValue,
            read: { $0.string(forKey: key).flatMap(Choice.init(rawValue:)) ?? fallback }, stored: { $0.rawValue }
        )
    }
}

/// Every stored preference of one state value. The reader, the writer of the
/// whole state, the writer of one field and the registered defaults all come
/// from this list, so a key is named in one place.
struct StoredPreferenceTable<State> {
    let preferences: [StoredPreference<State>]
    private let preferencesByField: [PartialKeyPath<State>: StoredPreference<State>]

    init(_ preferences: [StoredPreference<State>]) {
        self.preferences = preferences
        preferencesByField = Dictionary(uniqueKeysWithValues: preferences.map { ($0.field, $0) })
    }

    var keys: [String] { preferences.map(\.key) }

    var registeredDefaults: [String: Any] {
        var values: [String: Any] = [:]
        for preference in preferences {
            values[preference.key] = preference.registeredDefault
        }
        return values
    }

    /// `base` with every field replaced by its stored value.
    func state(from defaults: UserDefaults, startingFrom base: State) -> State {
        var state = base
        for preference in preferences {
            preference.read(defaults, &state)
        }
        return state
    }

    /// Writes every field.
    func store(_ state: State, in defaults: UserDefaults) {
        for preference in preferences {
            preference.write(state, defaults)
        }
    }

    /// Writes one field and leaves every other key as it is. Returns false when
    /// the field has no preference in this table.
    @discardableResult
    func store<Value>(_ field: KeyPath<State, Value>, of state: State, in defaults: UserDefaults) -> Bool {
        guard let preference = preferencesByField[field] else { return false }
        preference.write(state, defaults)
        return true
    }
}
