# Messaging hub client migration

Chat messages are delivered only on `/api/messagingHub` as the `ReceiveMessage` event. The
notifications hub at `/api/notificationsHub` delivers only `ReceiveNotification`; it no longer carries
chat, and the temporary bridge that copied `ReceiveMessage` onto it has been removed.

The chat client connects to `/api/messagingHub` with `tokenManager.getToken()` and receives the
`ReceiveMessage` payload. Notifications use `/api/notificationsHub` with the same Firebase
authentication setup. Both hubs reject anonymous connections; there is no anonymous fallback.

A new chat message still produces a separate, bounded inbox preview for the other participant. It
travels through the broker and Worker and arrives as `ReceiveNotification`. The hub send and the
broker publish run independently after the message is saved. Either can fail without failing the
send, and the broker publish is cancelled after five seconds. REST history (`GET /api/messages`) and the
inbox (`GET /api/notifications`) are authoritative when a realtime event is lost.

A browser tab still running a client from before the hub split misses live chat until it reloads.
Its history and inbox notices still work.

Configure the API and worker with the same Redis connection and backplane channel prefix. Use HTTPS
and ensure ingress and application request logs omit hub query strings, because the browser's
WebSocket and Server-Sent Events transports put the bearer token there. Verify signed-in notification
and chat delivery across the API and worker after each deployment.
