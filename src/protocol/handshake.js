'use strict';

const crypto = require('crypto');
const { MAGIC } = require('./constants.js');

function deriveAcceptKey(clientKey) {
    return crypto.createHash('sha1').update(clientKey + MAGIC).digest('base64');
}

function parseHttpRequest(raw) {
    const lines = raw.split('\r\n');
    const [method, path] = lines[0].split(' ');
    const headers = {};

    for (let i = 1; i < lines.length; i++) {
        const idx = lines[i].indexOf(':');
        if (idx === -1) continue;

        const key = lines[i].slice(0, idx).trim().toLowerCase();
        const value = lines[i].slice(idx + 1).trim();
        headers[key] = value;
    }

    return { method, path, headers };
}

function buildHandshakeResponse(acceptKey) {
    return (
        'HTTP/1.1 101 Switching Protocols\r\n' +
        'Upgrade: websocket\r\n' +
        'Connection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${acceptKey}\r\n\r\n`
    );
}

module.exports = {
    deriveAcceptKey,
    parseHttpRequest,
    buildHandshakeResponse
};