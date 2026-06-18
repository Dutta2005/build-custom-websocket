'use strict';

const crypto = require('crypto');
const { EventEmitter } = require('events');
const { FrameParser, buildFrame } = require('./protocol/frame.js');
const { OPCODES } = require('./protocol/constants.js');

class WebSocketClient extends EventEmitter {
    constructor(socket) {
        super();
        this.socket = socket;
        this.id = crypto.randomBytes(4).toString('hex');
        this._parser = new FrameParser();
        this._closed = false;
        this._fragments = [];

        socket.on('data', (chunk) => this._onData(chunk));
        socket.on('close', () => this._onSocketClose());
        socket.on('error', (err) => this.emit('error', err));
    }

    _onData(chunk) {
        const frames = this._parser.push(chunk);
        for (const frame of frames) {
            this._handleFrame(frame);
        }
    }

    _handleFrame(frame) {
        switch (frame.opcode) {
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

            case OPCODES.CONTINUATION: {
                this._fragments.push(frame);
                if (frame.fin) {
                    const combined = Buffer.concat(this._fragments.map((fragment) => fragment.payload));
                    const isBinary = this._fragments[0].opcode === OPCODES.BINARY;
                    this._fragments = [];
                    this.emit('message', isBinary ? combined : combined.toString('utf8'), isBinary);
                }
                break;
            }

            case OPCODES.PING:
                this._sendFrame(OPCODES.PONG, frame.payload);
                this.emit('ping', frame.payload);
                break;

            case OPCODES.PONG:
                this.emit('pong', frame.payload);
                break;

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

            default:
                this.emit('error', new Error(`Unsupported opcode: 0x${frame.opcode.toString(16)}`));
        }
    }

    _onSocketClose() {
        if (!this._closed) {
            this._closed = true;
            this.emit('close', 1006, 'Connection lost');
        }
    }

    send(data) {
        if (this._closed) return;

        const isBuffer = Buffer.isBuffer(data);
        const opcode = isBuffer ? OPCODES.BINARY : OPCODES.TEXT;
        this._sendFrame(opcode, data);
    }

    ping(data = Buffer.alloc(0)) {
        if (this._closed) return;

        this._sendFrame(OPCODES.PING, data);
    }

    close(code = 1000, reason = '') {
        if (this._closed) return;

        const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
        payload.writeUInt16BE(code, 0);
        payload.write(reason, 2, 'utf8');
        this._sendFrame(OPCODES.CLOSE, payload);
        this._closed = true;
    }

    _sendFrame(opcode, payload) {
        try {
            this.socket.write(buildFrame(opcode, payload));
        } catch (error) {
            this.emit('error', error);
        }
    }
}

module.exports = { WebSocketClient };