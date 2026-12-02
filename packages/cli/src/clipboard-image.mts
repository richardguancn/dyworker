import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { MAX_CLIPBOARD_IMAGE_BYTES } from "../../../electron/clipboard-image.mts";
import { compressImageBufferForModel, detectImageDimensions, MODEL_IMAGE_HARD_MAX_BYTES } from "../../../electron/local-image.mts";

const exec = promisify(execFile);

const macImageScript = `
ObjC.import("AppKit");
function run() {
  const clipboard = $.NSPasteboard.generalPasteboard;
  if (clipboard.isNil()) return;
  let image = clipboard.dataForType($.NSPasteboardTypePNG);
  if (image.isNil()) image = clipboard.dataForType("public.jpeg");
  if (image.isNil()) image = clipboard.dataForType($.NSPasteboardTypeTIFF);
  if (image.isNil()) return;
  const bitmap = $.NSBitmapImageRep.imageRepWithData(image);
  if (bitmap.isNil()) return;
  const png = bitmap.representationUsingTypeProperties($.NSPNGFileType, $.NSDictionary.dictionary);
  const output = !png.isNil() && Number(png.length) <= ${MODEL_IMAGE_HARD_MAX_BYTES}
    ? png
    : bitmap.representationUsingTypeProperties($.NSJPEGFileType, $({NSImageCompressionFactor: 0.82}));
  if (!output.isNil()) $.NSFileHandle.fileHandleWithStandardOutput.writeData(output);
}`;

const windowsImageScript = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$image = [System.Windows.Forms.Clipboard]::GetImage()
if ($null -eq $image) { return }
$memory = [System.IO.MemoryStream]::new()
try {
  $image.Save($memory, [System.Drawing.Imaging.ImageFormat]::Png)
  if ($memory.Length -gt ${MODEL_IMAGE_HARD_MAX_BYTES}) {
    $memory.SetLength(0)
    $memory.Position = 0
    $image.Save($memory, [System.Drawing.Imaging.ImageFormat]::Jpeg)
  }
  $memory.WriteTo([Console]::OpenStandardOutput())
} finally {
  $memory.Dispose()
  $image.Dispose()
}`;

export async function readClipboardImage(): Promise<string | null> {
  const windows: [string, string[]] = ["powershell.exe", ["-NoProfile", "-NonInteractive", "-STA", "-Command", windowsImageScript]];
  const commands: [string, string[]][] = process.platform === "darwin"
    ? [["/usr/bin/osascript", ["-l", "JavaScript", "-e", macImageScript]]]
    : process.platform === "win32" ? [windows] : [];
  if (process.platform === "linux") {
    if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) commands.push(windows);
    for (const mime of ["image/png", "image/jpeg"]) {
      if (process.env.WAYLAND_DISPLAY) commands.push(["wl-paste", ["--no-newline", "--type", mime]]);
      if (process.env.DISPLAY) commands.push(["xclip", ["-selection", "clipboard", "-t", mime, "-o"]]);
    }
  }
  if (!commands.length) throw new Error("当前环境无法读取系统剪贴板，可用 /image 附图。");

  let available = false;
  for (const [command, args] of commands) {
    let buffer: Buffer;
    try {
      const { stdout } = await exec(command, args, { encoding: "buffer", maxBuffer: MAX_CLIPBOARD_IMAGE_BYTES, timeout: 3000, windowsHide: true });
      available = true;
      buffer = stdout;
    } catch (error: any) {
      if (error?.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") throw new Error("剪贴板图片过大，请缩小图片后再试。");
      if (error?.code !== "ENOENT") available = true;
      continue;
    }
    const mime = buffer[0] === 0xff ? "image/jpeg" : "image/png";
    if (!detectImageDimensions(buffer, mime)) continue;
    const image = await compressImageBufferForModel(buffer, mime);
    if (!image.ok || !image.buffer) throw new Error(image.error || "无法处理剪贴板图片。");
    return `data:${image.mimeType};base64,${image.buffer.toString("base64")}`;
  }
  if (!available) throw new Error("读取剪贴板需要系统剪贴板工具，可用 /image 附图。");
  return null;
}
