'use strict';

function buildFrame(opcode, payload) {
    const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    const len = data.length;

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

    header[0] = 0x80 | (opcode & 0x0f);

    return Buffer.concat([header, data]);
}

class FrameParser {
    constructor() {
        this._buf = Buffer.alloc(0);
    }

    push(chunk) {
        this._buf = Buffer.concat([this._buf, chunk]);
        const frames = [];
        let frame;

        while ((frame = this._tryParse()) !== null) {
            frames.push(frame);
        }

        return frames;
    }

    _tryParse() {
        const buf = this._buf;
        if (buf.length < 2) return null;

        const byte0 = buf[0];
        const byte1 = buf[1];

        const fin = (byte0 & 0x80) !== 0;
        const opcode = byte0 & 0x0f;
        const masked = (byte1 & 0x80) !== 0;
        let payloadLen = byte1 & 0x7f;

        let offset = 2;

        if (payloadLen === 126) {
            if (buf.length < offset + 2) return null;
            payloadLen = buf.readUInt16BE(offset);
            offset += 2;
        } else if (payloadLen === 127) {
            if (buf.length < offset + 8) return null;
            payloadLen = buf.readUInt32BE(offset + 4);
            offset += 8;
        }

        let maskingKey = null;
        if (masked) {
            if (buf.length < offset + 4) return null;
            maskingKey = buf.slice(offset, offset + 4);
            offset += 4;
        }

        if (buf.length < offset + payloadLen) return null;
        let payload = buf.slice(offset, offset + payloadLen);

        if (masked && maskingKey) {
            payload = Buffer.from(payload);
            for (let i = 0; i < payload.length; i++) {
                payload[i] ^= maskingKey[i % 4];
            }
        }

        this._buf = buf.slice(offset + payloadLen);

        return { fin, opcode, masked, payload };
    }
}

module.exports = {
    buildFrame,
    FrameParser
};