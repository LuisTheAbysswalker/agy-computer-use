import Cocoa
import WebKit
import CoreGraphics
import CoreImage
import ApplicationServices
import Darwin
#if canImport(AVFoundation)
import AVFoundation
#endif
#if canImport(ScreenCaptureKit)
import ScreenCaptureKit
import CoreMedia
import CoreVideo
import IOSurface
#endif
signal(SIGPIPE, SIG_IGN)

if CommandLine.arguments.contains("--check-screen-access") {
    let granted = CGPreflightScreenCaptureAccess()
    let line = "{\"nativeScreenCaptureAccess\":\(granted ? "true" : "false")}\n"
    try? FileHandle.standardOutput.write(contentsOf: Data(line.utf8))
    exit(0)
}

let app = NSApplication.shared
let delegate = PipController()
app.delegate = delegate
app.run()

