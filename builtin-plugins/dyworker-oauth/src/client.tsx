import { createOAuthClientStore } from "./authStore";
import { RailAuthButton } from "./RailAuthButton";
import { AccountDialog } from "./AccountDialog";
import { AccountSettings } from "./AccountSettings";

export default {
  name: "dyworker-oauth-client",
  inject: ["slots", "pluginEvents", "shellUi"],
  apply(ctx: any) {
    const store = createOAuthClientStore(ctx);
    const injectStore = () => ({ store });

    ctx.slots.inject("rail.footer.action", () => ctx.slots.register({
      name: "rail.footer.action",
      id: "oauth-rail-button",
      key: "oauth-rail-button",
      order: 10,
      inject: injectStore,
    }, RailAuthButton));

    ctx.slots.inject("shell.overlay", () => ctx.slots.register({
      name: "shell.overlay",
      id: "oauth-account-dialog",
      key: "oauth-account-dialog",
      inject: injectStore,
    }, AccountDialog));

    ctx.slots.inject("settings.section", () => ctx.slots.register({
      name: "settings.section",
      id: "account",
      key: "account",
      group: "preferences",
      order: 10,
      icon: "key",
      label: () => "账户",
      keywords: ["登录", "账号", "统一身份", "OIDC", "OAuth"],
      inject: injectStore,
    }, AccountSettings));
  },
};
