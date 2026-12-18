import "client-only";
import { HubConnectionBuilder, LogLevel } from "@microsoft/signalr";
import type { Connect } from "./chat";
import { trustedOrigin } from "../contracts/origin";
export const messaging =
  (origin: string): Connect =>
  (events) => {
    const hub = new HubConnectionBuilder()
      .withUrl(trustedOrigin(origin) + "/api/messagingHub", {
        accessTokenFactory: events.token,
        withCredentials: false,
      })
      .configureLogging(LogLevel.None)
      .withAutomaticReconnect()
      .build();
    hub.on("ReceiveMessage", events.receive);
    hub.on("MessagingReady", events.ready);
    hub.onreconnecting(events.reconnecting);
    hub.onclose(events.closed);
    return {
      start: () => hub.start(),
      stop: () => {
        hub.off("ReceiveMessage", events.receive);
        hub.off("MessagingReady", events.ready);
        return hub.stop();
      },
    };
  };
