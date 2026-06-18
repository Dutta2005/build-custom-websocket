'use strict';

const { WebSocketServer } = require('./src/WebSocketServer');

const wss = new WebSocketServer({ port: 8080 });

wss.listen(() => {
    console.log('[WSS] Server ready. Connect a client to ws://localhost:8080');
    console.log('[WSS] Try: wscat -c ws://localhost:8080');
});

wss.on('connection', (ws) => {
    console.log(`[WSS] Client connected id=${ws.id} total=${wss.clients.size}`);

    ws.send(JSON.stringify({
        type: 'welcome',
        id: ws.id,
        message: 'Connected to hand-rolled WebSocket server!'
    }));

    ws.on('message', (text) => {
        console.log(`[WSS] Message from ${ws.id}: ${text}`);

        ws.send(JSON.stringify({
            type: 'echo',
            from: ws.id,
            payload: text,
            timestamp: new Date().toISOString()
        }));

        wss.broadcast(JSON.stringify({
            type: 'broadcast',
            from: ws.id,
            payload: text
        }), ws);
    });

    ws.on('ping', (data) => {
        console.log(`[WSS] Ping from ${ws.id}: ${data.toString()}`);
    });

    ws.on('close', (code, reason) => {
        console.log(`[WSS] Client disconnected id=${ws.id} code=${code} reason=${reason} remaining=${wss.clients.size}`);
    });

    ws.on('error', (err) => {
        console.error(`[WSS] Error on client ${ws.id}:`, err.message);
    });
});

wss.on('error', (err) => {
    console.error('[WSS] Server error:', err.message);
});

module.exports = { WebSocketServer };
