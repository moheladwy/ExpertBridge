// URL-keyed SignalR double for the client tests. '@microsoft/signalr' resolves here (see register.mjs).
// Every built connection keeps its own handlers under its concrete hub URL, so a frame emitted on one hub
// can never reach a listener registered on another hub.

const connections = [];
const hooks = new Map();

class HubConnectionDouble {
  constructor(url, options) {
    this.url = url;
    this.options = options;
    this.handlers = new Map();
    this.starts = 0;
    this.stops = 0;
    // Lifecycle callbacks are kept apart from hub event handlers, as in the real HubConnection.
    this.reconnecting = new Set();
    this.reconnected = new Set();
    this.closed = new Set();
  }

  onreconnecting(callback) {
    this.reconnecting.add(callback);
  }

  onreconnected(callback) {
    this.reconnected.add(callback);
  }

  onclose(callback) {
    this.closed.add(callback);
  }

  on(event, handler) {
    const handlers = this.handlers.get(event) ?? new Set();
    handlers.add(handler);
    this.handlers.set(event, handlers);
  }

  off(event, handler) {
    if (handler) this.handlers.get(event)?.delete(handler);
    else this.handlers.delete(event);
  }

  async start() {
    this.starts += 1;
    await hooks.get(this.url)?.onStart?.(this);
  }

  async stop() {
    this.stops += 1;
    await hooks.get(this.url)?.onStop?.(this);
  }

  /** Delivers one frame to this connection's handlers; returns how many handlers ran. */
  emit(event, payload) {
    const handlers = [...(this.handlers.get(event) ?? [])];
    for (const handler of handlers) handler(payload);
    return handlers.length;
  }
}

export class HubConnectionBuilder {
  withUrl(url, options) {
    this.url = url;
    this.options = options;
    return this;
  }

  withAutomaticReconnect() {
    return this;
  }

  build() {
    const connection = new HubConnectionDouble(this.url, this.options);
    connections.push(connection);
    return connection;
  }
}

const serverUrl = 'https://synthetic.invalid/api';
export const MESSAGING_HUB = `${serverUrl}/messagingHub`;
export const NOTIFICATIONS_HUB = `${serverUrl}/notificationsHub`;

export const hubs = {
  /** Every connection built since the last reset, in build order. */
  all: () => [...connections],
  /** Connections built for exactly this hub URL. */
  to: (url) => connections.filter((connection) => connection.url === url),
  latest: (url) => hubs.to(url).at(-1),
  /** Sends a frame to every open connection on exactly this hub URL; returns how many handlers ran. */
  emit(url, event, payload) {
    let delivered = 0;
    for (const connection of hubs.to(url)) {
      if (connection.stops === 0) delivered += connection.emit(event, payload);
    }
    return delivered;
  },
  /** Runs every open connection's onreconnecting callbacks on exactly this hub URL. */
  fireReconnecting(url, error) {
    for (const connection of hubs.to(url)) {
      if (connection.stops === 0) for (const callback of [...connection.reconnecting]) callback(error);
    }
  },
  /** Runs every open connection's onreconnected callbacks on exactly this hub URL. */
  fireReconnected(url, connectionId) {
    for (const connection of hubs.to(url)) {
      if (connection.stops === 0) for (const callback of [...connection.reconnected]) callback(connectionId);
    }
  },
  /** Installs start/stop behaviour for connections to this hub URL. */
  configure(url, hook) {
    hooks.set(url, hook);
  },
  reset() {
    connections.length = 0;
    hooks.clear();
  },
};
