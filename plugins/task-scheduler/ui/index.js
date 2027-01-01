import Tasks from "./Tasks.vue";
export default (ctx) => {
  ctx.page({
    feature: "task-scheduler:tasks",
    id: "tasks",
    sidebar: false,
    icon: "clock",
    title: "自动任务",
    section: "server",
    path: "/s/tasks",
    component: Tasks,
  });
  const parent = ctx.navigation.ensureGroup({
    key: "shared:more-plugins",
    title: "更多插件",
  });
  ctx.navigation.link({
    id: "tasks",
    page: "tasks",
    parent,
    icon: "clock",
    order: 10,
  });
};
