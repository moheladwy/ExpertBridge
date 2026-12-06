# Messaging hub client migration

The API now exposes messaging at `/api/messagingHub`. The notifications endpoint remains
`/api/notificationsHub` and continues to accept authenticated connections.

The chat client connects to `/api/messagingHub` with `tokenManager.getToken()` and receives the
existing `ReceiveMessage` payload. Notifications use `/api/notificationsHub` with the same
Firebase authentication setup.

Deploy the API and worker before the updated client. During the transition the API also publishes
chat messages to the legacy authenticated, recipient-scoped notification hub so older clients do
not lose real-time chat. Remove that compatibility path only once those clients have been retired.
