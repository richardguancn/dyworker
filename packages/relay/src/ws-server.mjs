// 极简 RFC 6455 WebSocket 服务端（纯 Node 原生实现，零第三方依赖）。
// 支持：握手校验、126/127 扩展长度、mask 解码、分片重组、ping/pong/close、单帧上限保护。
import crypto from "node:crypto";
import { EventEmitter } from "node:events";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const DEFAULT_MAX_PAYLOAD_BYTES = 16 * 1024 * 1024;

export function encodeWsFrame(opcode, payloadBuffer = Buffer.alloc(0)) {
  const payload = Buffer.isBuffer(payloadBuffer) ? payloadBuffer : Buffer.from(payloadBuffer);
  const length = payload.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

export class WebSocketConnection extends EventEmitter {
  constructor(socket, request, { maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES } = {}) {
    super();
    this.socket = socket;
    this.request = request;
    this.maxPayloadBytes = maxPayloadBytes;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentLength = 0;
    this.readyState = 1; // OPEN

    socket.setNoDelay(true);
    socket.on("data", (chunk) => this._onData(chunk));
    socket.on("end", () => this._finalizeClose(1006, "end"));
    socket.on("close", () => this._finalizeClose(1006, "close"));
    socket.on("error", (err) => {
      if (!this.closed) this.emit("error", err);
      this._finalizeClose(1006, "error");
    });
  }

  send(text) {
    if (this.closed || this.socket.destroyed) return false;
    const data = Buffer.isBuffer(text) ? text : Buffer.from(String(text), "utf8");
    const frame = encodeWsFrame(0x1, data);
    try {
      this.socket.write(frame);
      return true;
    } catch {
      return false;
    }
  }

  sendJson(obj) {
    return this.send(JSON.stringify(obj));
  }

  ping(payload = Buffer.alloc(0)) {
    if (this.closed || this.socket.destroyed) return false;
    try {
      this.socket.write(encodeWsFrame(0x9, payload));
      return true;
    } catch {
      return false;
    }
  }

  close(code = 1000, reason = "") {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    try {
      const reasonBuf = Buffer.from(String(reason || "").slice(0, 120), "utf8");
      const body = Buffer.alloc(2 + reasonBuf.length);
      body.writeUInt16BE(code, 0);
      reasonBuf.copy(body, 2);
      if (!this.socket.destroyed) {
        this.socket.write(encodeWsFrame(0x8, body));
      }
      this.socket.end();
    } catch {
      try { this.socket.destroy(); } catch {}
    }
    this.emit("close", code, reason);
  }

  _finalizeClose(code, reason) {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.fragments = [];
    this.fragmentLength = 0;
    this.buffer = Buffer.alloc(0);
    this.emit("close", code, reason);
  }

  _onData(chunk) {
    if (this.closed) return;
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk;

    while (this.buffer.length >= 2 && !this.closed) {
      const first = this.buffer[0];
      const second = this.buffer[1];
      const fin = (first & 0x80) !== 0;
      const rsv = first & 0x70;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLength = second & 0x7f;
      let offset = 2;

      if (rsv !== 0) {
        this.close(1002, "unsupported RSV bits");
        return;
      }

      if (payloadLength === 126) {
        if (this.buffer.length < 4) return;
        payloadLength = this.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLength === 127) {
        if (this.buffer.length < 10) return;
        const bigLen = this.buffer.readBigUInt64BE(2);
        if (bigLen > BigInt(this.maxPayloadBytes)) {
          this.close(1009, "payload too large");
          return;
        }
        payloadLength = Number(bigLen);
        offset = 10;
      }

      if (payloadLength > this.maxPayloadBytes) {
        this.close(1009, "payload too large");
        return;
      }

      const maskLength = masked ? 4 : 0;
      const frameEnd = offset + maskLength + payloadLength;
      if (this.buffer.length < frameEnd) return;

      let payload;
      if (masked) {
        const mask = this.buffer.subarray(offset, offset + 4);
        const raw = this.buffer.subarray(offset + 4, frameEnd);
        payload = Buffer.allocUnsafe(payloadLength);
        for (let i = 0; i < payloadLength; i++) {
          payload[i] = raw[i] ^ mask[i & 3];
        }
      } else {
        // RFC 6455 要求客户端必须 mask；为兼容严格性拒绝未 mask 帧
        this.close(1002, "client frames must be masked");
        return;
      }

      this.buffer = this.buffer.subarray(frameEnd);
      this._handleFrame(fin, opcode, payload);
    }
  }

  _handleFrame(fin, opcode, payload) {
    // 控制帧（close / ping / pong）
    if (opcode >= 0x8) {
      if (!fin || payload.length > 125) {
        this.close(1002, "invalid control frame");
        return;
      }
      if (opcode === 0x8) {
        let code = 1000;
        let reason = "";
        if (payload.length >= 2) {
          code = payload.readUInt16BE(0);
          reason = payload.subarray(2).toString("utf8");
        }
        this.close(code, reason);
        return;
      }
      if (opcode === 0x9) {
        if (!this.socket.destroyed) {
          try { this.socket.write(encodeWsFrame(0xa, payload)); } catch {}
        }
        return;
      }
      if (opcode === 0xa) {
        this.emit("pong", payload);
        return;
      }
      this.close(1002, "unknown control opcode");
      return;
    }

    if (opcode === 0x0) {
      if (!this.fragmentOpcode) {
        this.close(1002, "unexpected continuation frame");
        return;
      }
      this.fragmentLength += payload.length;
      if (this.fragmentLength > this.maxPayloadBytes) {
        this.close(1009, "message too large");
        return;
      }
      this.fragments.push(payload);
      if (fin) {
        const message = Buffer.concat(this.fragments);
        const msgOpcode = this.fragmentOpcode;
        this.fragments = [];
        this.fragmentOpcode = 0;
        this.fragmentLength = 0;
        this._dispatchMessage(msgOpcode, message);
      }
      return;
    }

    if (opcode !== 0x1 && opcode !== 0x2) {
      this.close(1002, "unsupported opcode");
      return;
    }

    if (fin) {
      this._dispatchMessage(opcode, payload);
    } else {
      this.fragmentOpcode = opcode;
      this.fragments = [payload];
      this.fragmentLength = payload.length;
    }
  }

  _dispatchMessage(opcode, payload) {
    if (opcode === 0x1) {
      this.emit("message", payload.toString("utf8"));
    } else {
      this.emit("binary", payload);
    }
  }
}

export function acceptWebSocketUpgrade(req, socket, head, { maxPayloadBytes = DEFAULT_MAX_PAYLOAD_BYTES } = {}) {
  const upgrade = String(req.headers.upgrade || "").toLowerCase();
  const key = String(req.headers["sec-websocket-key"] || "").trim();
  const version = String(req.headers["sec-websocket-version"] || "").trim();

  if (upgrade !== "websocket" || !key || version !== "13") {
    socket.write("HTTP/1.1 400 Bad Request\r\nContent-Type: text/plain\r\n\r\nInvalid WebSocket handshake");
    socket.destroy();
    return null;
  }

  const accept = crypto.createHash("sha1").update(key + WS_GUID).digest("base64");
  const headers = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
    "",
    "",
  ];
  socket.write(headers.join("\r\n"));

  const conn = new WebSocketConnection(socket, req, { maxPayloadBytes });
  if (head && head.length > 0) {
    conn._onData(head);
  }
  return conn;
}
