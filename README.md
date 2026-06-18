# Custom WebSocket Server Walkthrough

This project is a small WebSocket server written directly with Node.js core modules. It does not use any external WebSocket library. That is the main idea of the code: we build the protocol ourselves so we can understand how WebSocket works under the hood.

The code is now split into small modules. [server.js](server.js) is only the entrypoint, and the real logic lives under [src/](src/). This README explains the structure in simple English, block by block, and shows why each part exists.

## How can you test it

1. Install locally

```bash
git clone https://github.com/Dutta2005/build-custom-websocket.git
cd build-custom-websocket/
```

2. Now to run it, do the following

- run it

```bash
node server.js
```

- connect ws client (you need to install `wscat` to start this)

```bash
# npm install -g wscat
wscat -c ws://localhost:8080
```

## What This Server Does

The server:

- opens a normal TCP server with Node.js
- reads the HTTP upgrade request from a client
- completes the WebSocket handshake
- parses WebSocket frames
- sends text, binary, ping, pong, and close frames
- keeps track of connected clients
- echoes messages back to the sender
- broadcasts messages to other clients

## Project Structure

```text
my-websocket/
├── README.md
├── server.js
└── src/
    ├── WebSocketClient.js
    ├── WebSocketServer.js
    └── protocol/
        ├── constants.js
        ├── frame.js
        └── handshake.js
```

- `server.js` starts the demo server.
- `src/WebSocketServer.js` owns the TCP server and the upgrade handshake.
- `src/WebSocketClient.js` owns one connected WebSocket client.
- `src/protocol/handshake.js` handles HTTP upgrade parsing and handshake headers.
- `src/protocol/frame.js` builds frames and parses incoming frames.
- `src/protocol/constants.js` stores the shared WebSocket constants.

## Big Picture Flow

1. A client connects to the TCP port.
2. The client sends an HTTP request asking to upgrade to WebSocket.
3. The server checks the request and sends back the proper handshake response.
4. After that, the connection is no longer plain HTTP. It becomes a WebSocket connection.
5. The server then reads WebSocket frames from the socket.
6. When it receives a message, it can echo it back or broadcast it.

## Imports At The Top

```js
"use strict";

const net = require("net");
const crypto = require("crypto");
const { EventEmitter } = require("events");
```

- `'use strict';` turns on strict mode. This makes JavaScript more careful and helps catch mistakes earlier.
- `const net = require('net');` loads Node’s TCP networking module. We need this because WebSocket starts with a normal TCP connection.
- `const crypto = require('crypto');` loads Node’s crypto module. We use it to create the handshake accept key and to generate client IDs.
- `const { EventEmitter } = require('events');` loads EventEmitter. We use it so our classes can emit events like `message`, `close`, `ping`, and `error`.

## Constants

```js
const MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
```

- This is the fixed WebSocket magic string from RFC 6455.
- The client key and this magic string are combined during the handshake.
- Without this value, the server cannot create the correct `Sec-WebSocket-Accept` header.

```js
const OPCODES = {
  CONTINUATION: 0x0,
  TEXT: 0x1,
  BINARY: 0x2,
  CLOSE: 0x8,
  PING: 0x9,
  PONG: 0xa,
};
```

- This object gives names to WebSocket frame types.
- Using names like `TEXT` and `PING` is easier to read than remembering raw numbers.
- `CONTINUATION` is used when a message is split into multiple frames.
- `CLOSE`, `PING`, and `PONG` are control frames.

## Helper Functions

### `deriveAcceptKey(clientKey)`

```js
function deriveAcceptKey(clientKey) {
  return crypto
    .createHash("sha1")
    .update(clientKey + MAGIC)
    .digest("base64");
}
```

- This function creates the server’s handshake response key.
- The WebSocket spec says the server must take the client’s `Sec-WebSocket-Key`, add the magic string, hash it with SHA-1, then base64 encode it.
- We do this so the client can verify that the server really understands WebSocket.

### `parseHttpRequest(raw)`

```js
function parseHttpRequest(raw) {
  const lines = raw.split("\r\n");
  const [method, path] = lines[0].split(" ");
  const headers = {};
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(":");
    if (idx === -1) continue;
    const key = lines[i].slice(0, idx).trim().toLowerCase();
    const value = lines[i].slice(idx + 1).trim();
    headers[key] = value;
  }
  return { method, path, headers };
}
```

- `const lines = raw.split('\r\n');` breaks the HTTP request into lines.
- `const [method, path] = lines[0].split(' ');` reads the request line, such as `GET / HTTP/1.1`.
- `const headers = {};` creates an empty object to store headers.
- The `for` loop checks each line after the request line.
- `const idx = lines[i].indexOf(':');` finds the colon that separates a header name from its value.
- `if (idx === -1) continue;` skips any line that is not a valid header.
- `const key = ...toLowerCase();` stores header names in lowercase so later checks are easier and case-insensitive.
- `const value = ...trim();` removes extra spaces from the header value.
- `headers[key] = value;` saves the header.
- `return { method, path, headers };` gives the parsed request back to the caller.

### `buildHandshakeResponse(acceptKey)`

```js
function buildHandshakeResponse(acceptKey) {
  return (
    `HTTP/1.1 101 Switching Protocols\r\n` +
    `Upgrade: websocket\r\n` +
    `Connection: Upgrade\r\n` +
    `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
  );
}
```

- This builds the HTTP response that upgrades the connection.
- `101 Switching Protocols` means the server agrees to switch from HTTP to WebSocket.
- `Upgrade: websocket` tells the client the new protocol.
- `Connection: Upgrade` confirms that this is an upgrade request.
- `Sec-WebSocket-Accept` contains the value we computed earlier.
- The last `\r\n\r\n` ends the HTTP headers.

## Frame Builder

```
//  WebSocket frame layout (RFC 6455 §5.2):
//
//   Byte 0: FIN(1) RSV1(1) RSV2(1) RSV3(1) Opcode(4)
//   Byte 1: MASK(1) Payload len(7)
//     if len == 126 → next 2 bytes = actual length (uint16 BE)
//     if len == 127 → next 8 bytes = actual length (uint64 BE)
//   [4 bytes masking key if MASK=1]
//   payload bytes (XOR'd with masking key if masked)
//
//  Server → Client frames are NEVER masked (per spec).
```

This explains the function work.

```js
function buildFrame(opcode, payload) {
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    const len = data.length;
```

- `buildFrame` creates a WebSocket frame that the server sends to the client.
- `Buffer.isBuffer(payload)` checks whether the payload is already binary data.
- If it is not a buffer, we convert it to a UTF-8 buffer.
- `len` stores the payload size.
- We need the size because WebSocket frames encode length in the header.

```js
let header;
if (len < 126) {
  header = Buffer.alloc(2);
  header[1] = len;
} else if (len < 65536) {
  header = Buffer.alloc(4);
  header[1] = 126;
  header.writeUInt16BE(len, 2);
} else {
  header = Buffer.alloc(10);
  header[1] = 127;
  header.writeUInt32BE(Math.floor(len / 2 ** 32), 2);
  header.writeUInt32BE(len >>> 0, 6);
}
```

- `let header;` prepares space for the frame header.
- If the payload is small, the length fits directly in one byte.
- If the payload is medium-sized, WebSocket uses a special marker value `126` and then stores the real length in the next 2 bytes.
- If the payload is very large, WebSocket uses marker `127` and then stores the length in the next 8 bytes.
- `Buffer.alloc(...)` creates the needed header buffer.
- `writeUInt16BE` and `writeUInt32BE` write numbers in big-endian order, which is what the protocol expects.
- The code uses two 32-bit writes for the 64-bit case because JavaScript numbers are not true 64-bit integers.

```js
    header[0] = 0x80 | (opcode & 0x0f);

    return Buffer.concat([header, data]);
}
```

- `0x80` sets the FIN bit to 1, which means this is the final frame for the message.
- `(opcode & 0x0f)` keeps only the lower 4 bits for the opcode.
- `Buffer.concat([header, data])` joins the header and payload into one frame.
- The server can then write that frame directly to the socket.

## Frame Parser

This parser reads raw TCP bytes and turns them into WebSocket frame objects.

```js
class FrameParser {
    constructor() {
        this._buf = Buffer.alloc(0);
    }
```

- `FrameParser` stores data that has arrived from the socket but has not yet formed a complete frame.
- `this._buf` starts as an empty buffer.
- We need this because TCP data can arrive in small pieces, not always one complete frame at a time.

```js
    push(chunk) {
        this._buf = Buffer.concat([this._buf, chunk]);
        const frames = [];
        let frame;
        while ((frame = this._tryParse()) !== null) {
            frames.push(frame);
        }
        return frames;
    }
```

- `push(chunk)` adds new TCP data to the internal buffer.
- `Buffer.concat([this._buf, chunk])` keeps old unparsed data and appends the new chunk.
- `const frames = [];` prepares a list of parsed frames.
- The `while` loop keeps parsing as long as a complete frame exists.
- `return frames;` gives all parsed frames back to the caller.

```js
    _tryParse() {
        const buf = this._buf;
        if (buf.length < 2) return null;
```

- `_tryParse()` tries to parse only one frame.
- If there are fewer than 2 bytes, there is not enough data even for the base header.
- Returning `null` means “wait for more data.”

```js
const byte0 = buf[0];
const byte1 = buf[1];

const fin = (byte0 & 0x80) !== 0;
const opcode = byte0 & 0x0f;
const masked = (byte1 & 0x80) !== 0;
let payloadLen = byte1 & 0x7f;
```

- The first byte contains the FIN bit and opcode.
- The second byte contains the MASK bit and the payload length.
- `fin` tells us whether this is the last fragment of a message.
- `opcode` tells us what kind of frame this is.
- `masked` tells us whether the payload is masked.
- `payloadLen` starts with the 7-bit length value from the second byte.

```js
let offset = 2;
```

- `offset` points to the next unread byte.
- We start at 2 because the first 2 bytes are already used by the basic frame header.

```js
if (payloadLen === 126) {
  if (buf.length < offset + 2) return null;
  payloadLen = buf.readUInt16BE(offset);
  offset += 2;
} else if (payloadLen === 127) {
  if (buf.length < offset + 8) return null;
  payloadLen = buf.readUInt32BE(offset + 4);
  offset += 8;
}
```

- If the length marker is `126`, the real length is stored in the next 2 bytes.
- If the marker is `127`, the real length is stored in the next 8 bytes.
- The parser checks whether enough bytes are available before reading them.
- This prevents reading past the end of the buffer.
- For the 64-bit length case, the code only reads the low 32 bits because very large messages are not expected here.

```js
let maskingKey = null;
if (masked) {
  if (buf.length < offset + 4) return null;
  maskingKey = buf.slice(offset, offset + 4);
  offset += 4;
}
```

- Clients must mask frames they send.
- `maskingKey` stores the 4-byte key used to unmask the payload.
- The code checks that the full key is available before reading it.
- `buf.slice(...)` extracts the masking key.
- `offset += 4;` moves past the key.
- There is a small extra semicolon after `null`; it does not break anything, but it is unnecessary.

```js
if (buf.length < offset + payloadLen) return null;
let payload = buf.slice(offset, offset + payloadLen);
```

- Before reading the payload, the parser makes sure all payload bytes are present.
- If not, it returns `null` and waits for more TCP data.
- `payload` is the raw payload bytes.

```js
if (masked && maskingKey) {
  payload = Buffer.from(payload);
  for (let i = 0; i < payload.length; i++) {
    payload[i] ^= maskingKey[i % 4];
  }
}
```

- Masked payloads must be unmasked before the server can use them.
- `Buffer.from(payload)` copies the data first so we do not modify the original slice directly.
- The loop XORs every payload byte with the matching byte from the masking key.
- `i % 4` repeats the 4-byte key across the whole payload.

```js
        this._buf = buf.slice(offset + payloadLen);

        return { fin, opcode, masked, payload };
    }
}
```

- After reading one frame, the parser removes those bytes from its internal buffer.
- The remaining bytes stay there for the next frame.
- `return { fin, opcode, masked, payload };` gives the parsed frame to the caller.

## WebSocketClient

This class represents one connected WebSocket client.

```js
class WebSocketClient extends EventEmitter {
    constructor(socket) {
        super();
        this.socket = socket;
        this.id = crypto.randomBytes(4).toString('hex');
        this._parser = new FrameParser();
        this._closed = false;
        this._fragments = [];
```

- `WebSocketClient` extends `EventEmitter` so it can emit events.
- `super();` is required because the class inherits from `EventEmitter`.
- `this.socket = socket;` stores the raw TCP socket.
- `this.id = crypto.randomBytes(4).toString('hex');` gives each client a small random ID for logs.
- `this._parser = new FrameParser();` gives each client its own frame parser.
- `this._closed = false;` tracks whether the connection is already closed.
- `this._fragments = [];` stores fragmented frames until the full message is complete.

```js
        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._onSocketClose());
        socket.on('error', (err) => this.emit('error', err));
    }
```

- The socket listens for incoming data and passes it to `_onData`.
- When the socket closes, `_onSocketClose` handles cleanup.
- If the socket errors, the client emits its own `error` event.

### Reading Incoming Data

```js
    _onData(chunk) {
        const frames = this._parser.push(chunk);
        for (const frame of frames) {
            this._handleFrame(frame);
        }
    }
```

- This method receives raw TCP bytes from the socket.
- It pushes them into the frame parser.
- For every complete frame returned, it calls `_handleFrame`.

### Handling One Frame

```js
    _handleFrame(frame) {
        switch (frame.opcode) {
```

- A `switch` statement is used because frame handling depends on the opcode.
- Each opcode means a different type of WebSocket frame.

#### Text and Binary Frames

```js
            case OPCODES.TEXT:
            case OPCODES.BINARY: {
                if (!frame.fin) {
                    this._fragments = [frame];
                } else {
                    const text = frame.payload.toString('utf8');
                    this.emit('message', text, frame.opcode === OPCODES.BINARY);
                }
                break;
            }
```

- `TEXT` and `BINARY` are the normal message frame types.
- If `frame.fin` is false, the message is fragmented and this is only the first piece.
- In that case, the frame is stored in `_fragments`.
- If `frame.fin` is true, the message is complete in one frame.
- `frame.payload.toString('utf8')` converts the bytes to a string.
- `this.emit('message', ...)` tells the rest of the server that a message arrived.
- The second argument says whether the original frame was binary.

#### Continuation Frames

```js
            case OPCODES.CONTINUATION: {
                this._fragments.push(frame);
                if (frame.fin) {
                    const combined = Buffer.concat(this._fragments.map(f => f.payload));
                    const isBinary = this._fragments[0].opcode === OPCODES.BINARY;
                    this._fragments = [];
                    this.emit('message', isBinary ? combined : combined.toString('utf8'), isBinary);
                }
                break;
            }
```

- Continuation frames are used when a message is split across multiple frames.
- `this._fragments.push(frame);` saves each new fragment.
- When `frame.fin` is true, this is the last fragment.
- `Buffer.concat(...)` joins all payloads into one message.
- `isBinary` checks whether the original message started as binary.
- The fragment list is cleared after reassembly.
- The `message` event is emitted with the final combined data.

#### Ping Frames

```js
            case OPCODES.PING:
                this._sendFrame(OPCODES.PONG, frame.payload);
                this.emit('ping', frame.payload);
                break;
```

- A ping is a small control frame used to test whether the connection is alive.
- The server replies with a pong using the same payload.
- `this.emit('ping', frame.payload);` lets application code know a ping was received.

#### Pong Frames

```js
            case OPCODES.PONG:
                this.emit('pong', frame.payload);
                break;
```

- A pong is the response to a ping.
- The server does not need to reply again.
- It only emits a `pong` event.

#### Close Frames

```js
            case OPCODES.CLOSE: {
                let code = 1000;
                let reason = '';
                if (frame.payload.length >= 2) {
                    code = frame.payload.readUInt16BE(0);
                    reason = frame.payload.slice(2).toString('utf8');
                }
                this._sendFrame(OPCODES.CLOSE, frame.payload);
                this._closed = true;
                this.socket.end();
                this.emit('close', code, reason);
                break;
            }
```

- Close frames are used to shut down a WebSocket connection cleanly.
- `1000` is the normal close code for a regular shutdown.
- `reason` stores an optional human-readable close reason.
- If the payload has at least 2 bytes, those first 2 bytes are the close code.
- The rest of the payload is the close reason text.
- The server echoes the close frame back.
- `_closed` is set to true so the object knows it has already closed.
- `socket.end()` closes the TCP side of the connection.
- The `close` event tells the application that the connection ended.

#### Unsupported Frames

```js
            default:
                this.emit('error', new Error(`Unsupported opcode: 0x${frame.opcode.toString(16)}`));
        }
    }
```

- If the opcode is not handled, the server emits an error.
- This is safer than silently ignoring unknown frame types.

### Socket Close Handling

```js
    _onSocketClose() {
        if (!this._closed) {
            this._closed = true;
            this.emit('close', 1006, 'Connection lost');
        }
    }
```

- Sometimes the TCP socket closes without a proper WebSocket close frame.
- `1006` means the connection was closed abnormally.
- The `close` event still fires so the rest of the app can clean up.

### Public API

```js
    send(data) {
        if (this._closed) return;
        const isBuffer = Buffer.isBuffer(data);
        const opcode = isBuffer ? OPCODES.BINARY : OPCODES.TEXT;
        this._sendFrame(opcode, data);
    }
```

- `send()` is the main method for sending data to the client.
- It does nothing if the connection is already closed.
- If the data is a buffer, it sends a binary frame.
- Otherwise, it sends a text frame.
- `_sendFrame()` does the actual writing.

```js
    ping(data = Buffer.alloc(0)) {
        if (this._closed) return;
        this._sendFrame(OPCODES.PING, data);
    }
```

- `ping()` sends a ping frame.
- The default payload is an empty buffer.
- This is useful for connection checks or keepalive logic.

```js
    close(code = 1000, reason = '') {
        if (this._closed) return;
        const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
        payload.writeUInt16BE(code, 0);
        payload.write(reason, 2, 'utf8');
        this._sendFrame(OPCODES.CLOSE, payload);
        this._closed = true;
    }
```

- `close()` starts a clean WebSocket shutdown.
- It builds a close payload containing the close code and reason.
- `Buffer.alloc(...)` creates enough space for the 2-byte code plus the reason text.
- `writeUInt16BE` writes the close code.
- `write()` writes the reason string.
- The close frame is sent to the client.
- `_closed` is set so no more frames are sent after that.

```js
    _sendFrame(opcode, payload) {
        try {
            this.socket.write(buildFrame(opcode, payload));
        } catch (error) {
            this.emit('error', error);
        }
    }
}
```

- `_sendFrame()` is a helper used by `send`, `ping`, and `close`.
- It builds a WebSocket frame and writes it to the socket.
- The `try/catch` prevents the server from crashing if writing fails.
- Any failure is emitted as an error event.

## WebSocketServer

This class manages the whole server and all connected clients.

```js
class WebSocketServer extends EventEmitter {
    constructor(options = {}) {
        super();
        this.port = options.port || 8080;
        this.host = options.host || '0.0.0.0';
        this.clients = new Set();
```

- `WebSocketServer` also extends `EventEmitter`.
- `options = {}` gives the constructor a safe default if no options are passed.
- `this.port` chooses the listening port, defaulting to `8080`.
- `this.host` chooses the host address, defaulting to `0.0.0.0` so the server listens on all network interfaces.
- `this.clients = new Set();` stores active connected clients.
- A `Set` is used because it prevents duplicates and makes add/remove easy.

```js
        this._tcpServer = net.createServer((socket) => this._handleTCPConnection(socket));
    }
```

- `net.createServer(...)` creates the raw TCP server.
- Every new socket is passed to `_handleTCPConnection`.
- At this stage the connection is still plain TCP, not WebSocket yet.

### Listening And Closing

```js
    listen(callback) {
        this._tcpServer.listen(this.port, this.host, () => {
            console.log(`[WSS] Listening on ws://${this.host}:${this.port}`);
            if (callback) callback();
        });
        return this;
    }
```

- `listen()` starts the TCP server.
- The callback runs after the server begins listening.
- `console.log(...)` prints a helpful startup message.
- Returning `this` allows method chaining.

```js
    close(callback) {
        for (const client of this.clients) {
            client.close();
        }
        this._tcpServer.close(callback);
    }
```

- `close()` shuts down all connected clients first.
- Then it closes the TCP server itself.
- This is a clean shutdown path.

### Broadcasting

```js
    broadcast(data, excludeClient = null) {
        for (const client of this.clients) {
            if (client !== excludeClient) {
                client.send(data);
            }
        }
    }
```

- `broadcast()` sends the same message to all connected clients.
- `excludeClient` lets us skip one client, usually the sender.
- This is how chat-style broadcasting is implemented.

## Upgrade Handshake

```js
    _handleTCPConnection(socket) {
        let headerBuf = '';
        let upgraded = false;
```

- This method handles the new TCP socket.
- `headerBuf` stores incoming HTTP header text until the full request arrives.
- `upgraded` remembers whether the connection has already switched to WebSocket.

```js
        socket.on('data', (chunk) => {
            if (upgraded) return;

            headerBuf += chunk.toString('binary');
```

- The socket listens for incoming data.
- If the connection is already upgraded, the HTTP parser no longer needs to run.
- `chunk.toString('binary')` keeps the raw bytes in a one-byte-per-character form while waiting for the HTTP headers.
- This is used only during the handshake.

```js
if (!headerBuf.includes("\r\n\r\n")) return;
```

- HTTP headers end with a blank line.
- Until that marker appears, the request is not complete.
- The parser waits for more data.

```js
const req = parseHttpRequest(headerBuf);
```

- Once the full request is available, it is parsed into method, path, and headers.
- This gives us the information needed to validate the upgrade.

```js
if (
  req.headers["upgrade"]?.toLowerCase() !== "websocket" ||
  !req.headers["sec-websocket-key"] ||
  req.headers["connection"]?.toLowerCase() !== "upgrade"
) {
  socket.write("HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n");
  socket.destroy();
  return;
}
```

- This checks whether the client really wants to use WebSocket.
- `upgrade` must say `websocket`.
- `sec-websocket-key` must exist because it is required for the handshake.
- `connection` must say `upgrade`.
- If any of these checks fail, the server sends `400 Bad Request`.
- `socket.destroy();` closes the connection immediately.
- This protects the server from accepting invalid requests.

```js
const clientKey = req.headers["sec-websocket-key"];
const acceptKey = deriveAcceptKey(clientKey);
const response = buildHandshakeResponse(acceptKey);

socket.write(response);
upgraded = true;
```

- The client key is read from the request.
- `deriveAcceptKey()` creates the response key required by the protocol.
- `buildHandshakeResponse()` creates the HTTP upgrade response.
- `socket.write(response);` sends the handshake response back to the client.
- `upgraded = true;` marks the connection as WebSocket so the HTTP parser stops running.

```js
const ws = new WebSocketClient(socket);
this.clients.add(ws);
```

- The raw socket is now wrapped in a `WebSocketClient` object.
- That object handles frame parsing and WebSocket events.
- The client is added to the server’s client set.

```js
ws.on("close", () => {
  this.clients.delete(ws);
  this.emit("disconnect", ws);
});
```

- When the client closes, it is removed from the active client list.
- The server also emits `disconnect` so application code can react.

```js
            ws.on('error', (err) => this.emit('error', err, ws));

            this.emit('connection', ws, req);
        });
```

- Client errors are forwarded to the server.
- The server emits `connection` so application code knows a new WebSocket client is ready.
- The original HTTP request is passed along too, which can be useful for reading the path or headers.

```js
        socket.on('error', (err) => socket.destroy());
    }
}
```

- If the raw socket errors during the handshake, it is destroyed.
- This prevents a broken connection from hanging around.

## Demo Server At The Bottom

```js
const wss = new WebSocketServer({ port: 8080 });
```

- This creates one server instance.
- It listens on port `8080`.
- This is the demo entry point for the file.

```js
wss.listen(() => {
  console.log("[WSS] Server ready. Connect a client to ws://localhost:8080");
  console.log("[WSS] Try: wscat -c ws://localhost:8080");
});
```

- `listen()` starts the server.
- The callback prints a friendly message.
- The `wscat` example shows one easy way to test the server from the terminal.

```js
wss.on('connection', (ws, req) => {
    console.log(`[WSS] Client connected id=${ws.id} total=${wss.clients.size}`);
```

- This runs whenever a new WebSocket client connects.
- It logs the client ID and the total number of clients.
- The `req` argument is available if you want to inspect the request later.

### Welcome Message

```js
ws.send(
  JSON.stringify({
    type: "welcome",
    id: ws.id,
    message: "Connected to hand-rolled WebSocket server!",
  }),
);
```

- The server sends a welcome message right after connection.
- `JSON.stringify(...)` converts the object to a text message.
- The message includes a type, the client ID, and a readable explanation.
- This is useful for confirming that the connection works.

### Message Event

```js
    ws.on('message', (text) => {
        console.log(`[WSS] Message from ${ws.id}: ${text}`);
```

- This runs whenever the client sends a message.
- The server prints the message to the console.

```js
ws.send(
  JSON.stringify({
    type: "echo",
    from: ws.id,
    payload: text,
    timestamp: new Date().toISOString(),
  }),
);
```

- The server echoes the message back to the same client.
- This proves the send path is working.
- The response also includes the sender ID and a timestamp.

```js
        wss.broadcast(JSON.stringify({
            type: 'broadcast',
            from: ws.id,
            payload: text
        }), ws);
    });
```

- The same message is then broadcast to everyone else.
- `ws` is passed as the excluded client so the sender does not receive the broadcast twice.
- This is a simple chat-style behavior.

### Ping Event

```js
ws.on("ping", (data) => {
  console.log(`[WSS] Ping from ${ws.id}: ${data.toString()}`);
});
```

- This logs any ping received from the client.
- `data.toString()` makes the payload easy to read in the console.

### Close Event

```js
ws.on("close", (code, reason) => {
  console.log(
    `[WSS] Client disconnected id=${ws.id} code=${code} reason=${reason} remaining=${wss.clients.size}`,
  );
});
```

- This logs when the client disconnects.
- It shows the close code and reason.
- It also shows how many clients are still connected.

### Error Event

```js
    ws.on('error', (err) => {
        console.error(`[WSS] Error on client ${ws.id}:`, err.message);
    });
});

wss.on('error', (err, ws) => {
    console.error(`[WSS] Server error:`, err.message);
});
```

- Client errors are logged with the client ID.
- Server errors are logged separately.
- Keeping these separate helps with debugging.

### Exporting The Classes

```js
module.exports = { WebSocketServer, WebSocketClient, buildFrame, FrameParser };
```

- This exports the main pieces of the file.
- Other files can import the server class, client class, frame builder, and parser.
- Even though this file also runs a demo server at the bottom, the exported objects make the code reusable.

## How To Run

Run the server with:

```bash
node server.js
```

Then connect with a tool like `wscat`:

```bash
wscat -c ws://localhost:8080
```

If the connection works, you should see a welcome message from the server.

## Why This Code Is Useful

This code is useful because it shows the real WebSocket protocol instead of hiding it behind a package.

It teaches:

- how the HTTP upgrade handshake works
- how WebSocket frames are laid out
- why client frames are masked
- how ping, pong, and close frames work
- how to manage multiple clients

## Important Notes

- This is a learning-focused server, not a production-ready one.
- It handles the basic WebSocket flow, but it does not cover every edge case in the full RFC.
- The code is still very good for understanding the protocol step by step.
- If you want, this README can also be expanded into a beginner tutorial with diagrams and message examples.
