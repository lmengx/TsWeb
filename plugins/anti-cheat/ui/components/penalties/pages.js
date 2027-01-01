import { h, provide, ref, watch } from "vue";

import { summary, markStyle } from "./model.js";
import { gatedRequest } from "../../utils/api.js";
import Editor from "./Editor.vue";
import Counts from "./Counts.vue";
import "./style.css";

export default (ctx, preview) => {
  const wrap = (page) => ({
    setup() {
      const options = ref([]);
      provide("ac-penalties", options);
      if (page.id !== "logs")
        watch(
          () => ctx.state.serverId,
          async (id) => {
            options.value = [];
            const data = await gatedRequest(
              "/api/anticheat/penalties?view=choices",
            ).catch(() => null);
            if (!data?.policies) return;
            if (id === ctx.state.serverId)
              options.value = data.policies.map((p) => ({
                key: "tier:" + p.id,
                name: p.name,
                icon: p.icon,
                style: markStyle(p),
                hint: summary(p, page.id === "items"),
              }));
          },
          { immediate: true },
        );
      return () =>
        h(
          page.component,
          null,
          page.id === "logs"
            ? { counts: () => h(Counts, { key: ctx.state.serverId }) }
            : undefined,
        );
    },
  });

  return {
    wrap,
    editor: {
      setup: () => () => h(Editor, { key: ctx.state.serverId, preview }),
    },
  };
};
