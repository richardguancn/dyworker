import { RemoteRelayCard } from "./RemoteRelayCard";

export default {
  name: "dyworker-remote-relay-client",
  inject: ["slots", "pluginEvents", "shellUi"],
  apply(ctx: any) {
    function BoundRemoteRelayCard() {
      return <RemoteRelayCard pluginEvents={ctx.pluginEvents} shellUi={ctx.shellUi} />;
    }
    ctx.slots.inject("settings.channels.top", () =>
      ctx.slots.register(
        {
          name: "settings.channels.top",
          id: "remote-relay",
          key: "remote-relay",
          order: 10,
          label: () => "App 远程连接",
        },
        BoundRemoteRelayCard,
      ),
    );
  },
};
