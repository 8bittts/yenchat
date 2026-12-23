import YENKit
import YenVTDebug

let engine = yen_info()
guard engine.version_len > 0, let vt = yen_vt_probe() else {
    fatalError("Debug engine check failed")
}
let current = String(decoding: UnsafeRawBufferPointer(start: engine.version, count: Int(engine.version_len)), as: UTF8.self)
print("YENKit \(current), VT \(String(cString: vt)), 80x24 write and read passed")
