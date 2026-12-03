// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "SchotyAPI",
    platforms: [.iOS(.v26), .macOS(.v26)],
    products: [.library(name: "SchotyAPI", targets: ["SchotyAPI"])],
    dependencies: [
        .package(url: "https://github.com/apple/swift-openapi-runtime", exact: "1.13.4"),
        .package(url: "https://github.com/apple/swift-openapi-urlsession", exact: "1.4.0"),
        .package(url: "https://github.com/apple/swift-http-types", exact: "1.8.0"),
    ],
    targets: [
        .target(
            name: "SchotyAPI",
            dependencies: [
                .product(name: "OpenAPIRuntime", package: "swift-openapi-runtime"),
                .product(name: "OpenAPIURLSession", package: "swift-openapi-urlsession"),
                .product(name: "HTTPTypes", package: "swift-http-types"),
            ]
        ),
        .testTarget(
            name: "SchotyAPITests",
            dependencies: ["SchotyAPI", .product(name: "HTTPTypes", package: "swift-http-types")]
        ),
    ]
)
