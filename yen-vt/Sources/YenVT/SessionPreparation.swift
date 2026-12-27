import Darwin

extension LaunchSpec {
    /// Apply once to a direct command with host-vetted session settings, before login.
    func preparingDirectSession(resources: ShellResources?) throws -> (launch: LaunchSpec, ttyFile: String?) {
        try validate()
        var launch = self
        launch.environment.removeValue(forKey: "ZMX_SESSION")
        let recorded = launch.environment.removeValue(forKey: "YEN_PERSISTENT_SESSION_ZMX")
        guard let name = launch.environment.removeValue(forKey: "YEN_PERSISTENT_SESSION"),
              (1...64).contains(name.utf8.count),
              name.allSatisfy({ $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }) else {
            return (launch, nil)
        }

        let binary = recorded.flatMap(Self.sessionExecutable) ?? resources.flatMap { resource -> String? in
            let root = resource.directory.utf8
            guard let slash = root.lastIndex(of: UInt8(ascii: "/")) else { return nil }
            return Self.sessionExecutable(String(decoding: root[...slash], as: UTF8.self) + "bin/zmx")
        }
        guard let binary else { return (launch, nil) }
        launch.executable = binary
        launch.arguments = ["attach", name, executable] + arguments
        let tty = launch.environment["ZMX_DIR"].flatMap { path in
            path.utf8.first == UInt8(ascii: "/") ? path + "/" + name + ".tty" : nil
        }
        return (launch, tty)
    }

    private static func sessionExecutable(_ path: String) -> String? {
        var info = stat()
        guard path.utf8.first == UInt8(ascii: "/"), stat(path, &info) == 0,
              info.st_mode & S_IFMT == S_IFREG, access(path, X_OK) == 0 else { return nil }
        return path
    }
}
