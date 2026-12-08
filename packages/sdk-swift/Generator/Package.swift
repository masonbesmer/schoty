// swift-tools-version: 6.0
// Pinned generator used by `task generate`; kept apart so app builds never resolve it.
import PackageDescription

let package = Package(
    name: "SchotyAPIGenerator",
    platforms: [.macOS(.v15)],
    dependencies: [.package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4")]
)
