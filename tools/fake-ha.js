// SPDX-License-Identifier: GPL-2.0-or-later
//
// A tiny stand-in for Home Assistant, for trying Home Bar's notifications in the
// devshell without a real server: WebSocket API (auth, empty snapshot, call_service,
// mobile_app push channel) and the Mobile App HTTP API (registration, webhook).
//
//   gjs -m tools/fake-ha.js [port]           default port 18123, token "fake-token"
//   curl -d '{"title":"Hi","message":"Test","data":{"actions":[{"action":"OK","title":"OK"}]}}' \
//        http://127.0.0.1:18123/fake/notify   push a notification to every channel
//   curl -X POST http://127.0.0.1:18123/fake/forget   forget all registrations (as if deleted)
//   "data": {"image": "/fake/image.svg"}             an image (loaded with the token)
//
// Everything Home Bar sends (registrations, webhook calls, confirmations) is printed.
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

const PORT = Number(ARGV[0] ?? 18123);
const TOKEN = 'fake-token';
const decoder = new TextDecoder();
const encoder = new TextEncoder();

const registrations = new Map();   // webhook_id → registration data
const channels = new Map();        // webhook_id → {conn, id}

const log = (...args) => print(`[fake-ha] ${args.join(' ')}`);

function reply(msg, status, body) {
    msg.set_status(status, null);
    if (body !== undefined)
        msg.get_response_body().append(encoder.encode(JSON.stringify(body)));
    msg.get_response_headers().set_content_type('application/json', null);
}

function bodyOf(msg) {
    const bytes = msg.get_request_body().flatten();
    try {
        return JSON.parse(decoder.decode(bytes.get_data() ?? new Uint8Array()));
    } catch {
        return null;
    }
}

function push(data) {
    let n = 0;
    for (const [webhook, {conn, id}] of channels) {
        const event = {...data, hass_confirm_id: GLib.uuid_string_random()};
        conn.send_text(JSON.stringify({type: 'event', id, event}));
        log(`push to ${registrations.get(webhook)?.device_name}: ${JSON.stringify(event)}`);
        n++;
    }
    return n;
}

const server = new Soup.Server();

server.add_handler('/api/mobile_app/registrations', (_s, msg) => {
    if (msg.get_method() !== 'POST')
        return reply(msg, 405);
    if (msg.get_request_headers().get_one('Authorization') !== `Bearer ${TOKEN}`)
        return reply(msg, 401, {message: 'Unauthorized'});
    const data = bodyOf(msg);
    // the real server updates the entry of a device that registers again
    for (const [webhook, reg] of registrations) {
        if (reg.device_id === data.device_id)
            registrations.delete(webhook);
    }
    const webhook = GLib.uuid_string_random().replace(/-/g, '');
    registrations.set(webhook, data);
    log(`registration: ${JSON.stringify(data)}`);
    return reply(msg, 201, {webhook_id: webhook, secret: null, cloudhook_url: null, remote_ui_url: null});
});

server.add_handler('/api/webhook', (_s, msg, path) => {
    const webhook = path.split('/').pop();
    if (!registrations.has(webhook))
        return reply(msg, 410);
    log(`webhook: ${JSON.stringify(bodyOf(msg))}`);
    return reply(msg, 200, {});
});

server.add_handler('/fake/notify', (_s, msg) => {
    const n = push(bodyOf(msg) ?? {message: 'Test'});
    reply(msg, 200, {sent: n});
});

// an image for data.image ("/fake/image.svg": the Home Bar logo), only with the token
server.add_handler('/fake/image.svg', (_s, msg) => {
    if (msg.get_request_headers().get_one('Authorization') !== `Bearer ${TOKEN}`)
        return reply(msg, 401);
    const [, bytes] = GLib.file_get_contents(GLib.build_filenamev([GLib.get_current_dir(), 'docs', 'logo.svg']));
    msg.set_status(200, null);
    msg.get_response_headers().set_content_type('image/svg+xml', null);
    msg.get_response_body().append(bytes);
    return undefined;
});

server.add_handler('/fake/forget', (_s, msg) => {
    registrations.clear();
    log('all registrations forgotten');
    reply(msg, 200, {});
});

server.add_websocket_handler('/api/websocket', null, null, (_s, _msg, _path, conn) => {
    conn.max_incoming_payload_size = 0;
    log('ws: connected');
    conn.send_text(JSON.stringify({type: 'auth_required', ha_version: '2026.11.1'}));
    conn.connect('message', (_c, _type, bytes) => {
        const req = JSON.parse(decoder.decode(bytes.toArray()));
        if (req.type !== 'auth')
            log(`ws: ${req.type}`);
        const result = (value = null) => conn.send_text(JSON.stringify({id: req.id, type: 'result', success: true, result: value}));
        const error = (code, message) => conn.send_text(JSON.stringify({id: req.id, type: 'result', success: false, error: {code, message}}));
        switch (req.type) {
        case 'auth':
            conn.send_text(JSON.stringify(req.access_token === TOKEN
                ? {type: 'auth_ok', ha_version: '2026.11.1'}
                : {type: 'auth_invalid', message: 'Invalid access token'}));
            break;
        case 'get_states':
        case 'config/entity_registry/list':
        case 'config/device_registry/list':
        case 'config/area_registry/list':
        case 'config_entries/get':
            result([]);
            break;
        case 'mobile_app/push_notification_channel':
            if (!registrations.has(req.webhook_id))
                return error('not_found', 'Webhook ID not found');
            channels.set(req.webhook_id, {conn, id: req.id});
            log(`push channel open for ${registrations.get(req.webhook_id).device_name}`);
            return result();
        case 'mobile_app/push_notification_confirm':
            log(`confirmed ${req.confirm_id}`);
            return result();
        case 'call_service':
            log(`call_service ${req.domain}.${req.service} ${JSON.stringify(req.service_data)}`);
            if (req.domain === 'notify' && req.service.startsWith('mobile_app_'))
                push({message: req.service_data?.message ?? '', title: req.service_data?.title, data: req.service_data?.data});
            return result({});
        default:
            result();
        }
        return undefined;
    });
    conn.connect('closed', () => {
        for (const [webhook, ch] of channels) {
            if (ch.conn === conn)
                channels.delete(webhook);
        }
    });
});

server.listen_local(PORT, Soup.ServerListenOptions.IPV4_ONLY);
log(`listening on http://127.0.0.1:${PORT} (token "${TOKEN}")`);
new GLib.MainLoop(null, false).run();
