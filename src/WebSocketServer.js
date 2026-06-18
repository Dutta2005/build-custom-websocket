'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const { deriveAcceptKey, parseHttpRequest, buildHandshakeResponse } = require('./protocol/handshake.js');
const { WebSocketClient } = require('./WebSocketClient.js');

class WebSocketServer extends EventEmitter {
    constructor(options = {}) {
        super();
        this.port = options.port || 8080;
        this.host = options.host || '0.0.0.0';
        this.clients = new Set();

        this._tcpServer = net.createServer((socket) => this._handleTCPConnection(socket));
    }

    listen(callback) {
        this._tcpServer.listen(this.port, this.host, () => {
            console.log(`[WSS] Listening on ws://${this.host}:${this.port}`);
            if (callback) callback();
        });

        return this;
    }

    close(callback) {
        for (const client of this.clients) {
            client.close();
        }

        this._tcpServer.close(callback);
    }

    broadcast(data, excludeClient = null) {
        for (const client of this.clients) {
            if (client !== excludeClient) {
                client.send(data);
            }
        }
    }

    _handleTCPConnection(socket) {
        let headerBuf = '';
        let upgraded = false;

        socket.on('data', (chunk) => {
            if (upgraded) return;

            headerBuf += chunk.toString('binary');

            if (!headerBuf.includes('\r\n\r\n')) return;

            const req = parseHttpRequest(headerBuf);

            if (
                req.headers['upgrade']?.toLowerCase() !== 'websocket' ||
                !req.headers['sec-websocket-key'] ||
                req.headers['connection']?.toLowerCase() !== 'upgrade'
            ) {
                socket.write('HTTP/1.1 400 Bad Request\r\nContent-Length: 0\r\n\r\n');
                socket.destroy();
                return;
            }

            const clientKey = req.headers['sec-websocket-key'];
            const acceptKey = deriveAcceptKey(clientKey);
            const response = buildHandshakeResponse(acceptKey);

            socket.write(response);
            upgraded = true;

            const ws = new WebSocketClient(socket);
            this.clients.add(ws);

            ws.on('close', () => {
                this.clients.delete(ws);
                this.emit('disconnect', ws);
            });

            ws.on('error', (err) => this.emit('error', err, ws));

            this.emit('connection', ws, req);
        });

        socket.on('error', () => socket.destroy());
    }
}

module.exports = { WebSocketServer };