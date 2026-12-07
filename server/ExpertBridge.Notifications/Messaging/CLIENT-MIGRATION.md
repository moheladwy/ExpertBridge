# Messaging hub client migration

The API now exposes messaging at `/api/messagingHub`. The notifications endpoint remains
`/api/notificationsHub` and continues to accept authenticated connections.

The chat client connects to `/api/messagingHub` with `tokenManager.getToken()` and receives the
existing `ReceiveMessage` payload. Notifications use `/api/notificationsHub` with the same
Firebase authentication setup.

Coordinate the API, worker, and client rollout. The previous client did not send a bearer token
when opening the notification hub, so it will lose live notifications and chat until it reloads the
updated client. The legacy endpoint can carry chat only for clients that already authenticate;
do not allow anonymous fallback to preserve compatibility.

Configure the API and worker with the same Redis connection and backplane channel prefix. Use HTTPS
and ensure ingress and application request logs omit hub query strings, because the browser's
WebSocket and Server-Sent Events transports put the bearer token there. Verify signed-in notification
and chat delivery across the API and worker before completing the rollout.
