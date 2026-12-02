import { PassThrough, type TransformCallback } from "node:stream";
import { StringDecoder } from "node:string_decoder";

const PASTE_START = "\x1b[200~";
const PASTE_END = "\x1b[201~";
export const ENABLE_TERMINAL_PASTE = "\x1b[?2004h";
export const DISABLE_TERMINAL_PASTE = "\x1b[?2004l";

// 在 readline 解析按键前收下粘贴内容，避免把其中的换行和控制字符当作按键。
export class TerminalPasteInput extends PassThrough {
  onPasteStart?: () => void;
  onPasteEnd?: (text: string) => void;
  private readonly decoder = new StringDecoder("utf8");
  private parts: string[] | undefined;
  private pending = "";
  private escapeTimer: ReturnType<typeof setTimeout> | undefined;

  private forward(text: string) {
    if (!text) return;
    if (this.parts) this.parts.push(text);
    else this.push(text);
  }

  override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
    clearTimeout(this.escapeTimer);
    let text = this.pending + this.decoder.write(chunk);
    this.pending = "";
    while (text && !this.destroyed) {
      const boundary = this.parts ? PASTE_END : PASTE_START;
      const index = text.indexOf(boundary);
      if (index >= 0) {
        this.forward(text.slice(0, index));
        text = text.slice(index + boundary.length);
        if (this.parts) {
          const paste = this.parts.join("").replace(/\r\n?/g, "\n");
          this.parts = undefined;
          this.onPasteEnd?.(paste);
        } else {
          this.parts = [];
          this.onPasteStart?.();
        }
        continue;
      }

      // 终端可能把定界符拆到不同的数据块，保留末尾可能属于定界符的字节。
      let suffix = Math.min(text.length, boundary.length - 1);
      while (suffix > 0 && !text.endsWith(boundary.slice(0, suffix))) suffix -= 1;
      this.pending = text.slice(text.length - suffix);
      this.forward(text.slice(0, text.length - suffix));
      break;
    }
    if (this.pending && !this.parts) {
      // 单独按 Esc 也会匹配定界符的开头，短暂等待后仍交回 readline 处理。
      this.escapeTimer = setTimeout(() => {
        const pending = this.pending;
        this.pending = "";
        this.forward(pending);
      }, 35);
    }
    done();
  }

  override _flush(done: TransformCallback) {
    clearTimeout(this.escapeTimer);
    this.forward(this.pending + this.decoder.end());
    done();
  }

  override _destroy(error: Error | null, done: (error: Error | null) => void) {
    clearTimeout(this.escapeTimer);
    super._destroy(error, done);
  }
}
