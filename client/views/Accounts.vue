<script setup>
import { ref, computed, watch, onUnmounted, nextTick } from "vue";
import UiSelect from "../ui/UiSelect.vue";
import GroupMembersDialog from "../ui/GroupMembersDialog.vue";
import AccountActionDialog from "../ui/AccountActionDialog.vue";
import AccountDialog from "../ui/AccountDialog.vue";
import ChangePasswordModal from "../ui/ChangePasswordModal.vue";
import AccountWindow from "../ui/AccountWindow.vue";
import NavIcon from "../ui/NavIcon.vue";
import PermissionEditor from "../ui/PermissionEditor.vue";
import { useHost, useResource, UiResource, UiModal, UiPager } from "@tsweb/client";
const host = useHost(),
  draft = ref(null),
  errorText = ref(""),
  busy = ref(false);
const passwordOpen = ref(false),
  passwordTarget = ref(null),
  pendingAction = ref(null);
const canManage = computed(() => host.canFeature("accounts:manage"));
// Web can be delivered independently of the accounts plugin.
const canEditPresets = computed(() => host.canAction?.("accounts.presets.update") === true);
const presetUpgrade = "请先更新账户核心至 0.2.4 或更高版本，刷新后即可新建和编辑预设。";
const catalog = ref({ modules: [] });
const presets = ref([]),
  permissionScope = ref(""),
  fromPreset = ref(true),
  reuseId = ref("");
const reuseSource = computed(() =>
  fromPreset.value
    ? sourcePresets.value.find((p) => p.id === reuseId.value)
    : sourceAccounts.value.find((a) => a.username === reuseId.value),
);
function switchSourceMode(preset) {
  fromPreset.value = preset;
  reuseId.value = "";
  reuseNotice.value = "";
}
const presetDraft = ref(null);
// Older account plugins expose snapshots only. Enable live membership only when the server supports it.
const groupMode = computed(() => Array.isArray(data.value?.permissionGroups));
const groups = computed(() => data.value?.permissionGroups || []);
const definitions = computed(() => (groupMode.value ? groups.value : presets.value));
const assignOnly = computed(() => groupMode.value && !draft.value?.preset);
const groupById = computed(() => new Map(groups.value.map((group) => [group.id, group])));
const groupMembers = computed(() => {
  const members = new Map(groups.value.map((group) => [group.id, []]));
  for (const account of accounts.value) members.get(account.groupId)?.push(account.username);
  return members;
});
const membersOf = (id) => groupMembers.value.get(id) || [];
const groupOptions = computed(() =>
  groups.value.map((group) => ({
    value: group.id,
    label: group.name,
    detail: membersOf(group.id).length + " 人",
  })),
);
const assignment = computed(() =>
  draft.value?.role === "subadmin" ? groupById.value.get(draft.value.groupId) : null,
);
const original = computed(() =>
  draft.value?.editing && !draft.value.preset
    ? accounts.value.find((a) => a.username === draft.value.username)
    : null,
);
const incompleteAssignment = computed(
  () => assignOnly.value && draft.value?.role === "subadmin" && !assignment.value,
);
const sourceAccounts = computed(() =>
  accounts.value.filter((a) => !groupMode.value || a.role === "subadmin"),
);
const sourcePresets = computed(() => presets.value.filter((p) => !groupMode.value || p.role === "subadmin"));
const canMoveMembers = computed(() => host.canAction?.("accounts.groups.members") === true);
const managingGroup = ref(null);
async function membersUpdated() {
  managingGroup.value = null;
  await refresh();
}
const memberFilter = ref("");
function viewMembers(id) {
  showPresets.value = false;
  accountSearch.value = "";
  memberFilter.value = id;
  accountPage.value = 1;
}

const duplicatePresetNames = computed(() => {
  const seen = new Set(),
    duplicates = new Set();
  for (const { name } of presets.value) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  return duplicates;
});
const presetOptions = computed(() =>
  sourcePresets.value.map((preset) => ({
    value: preset.id,
    label: preset.name + (duplicatePresetNames.value.has(preset.name) ? " · " + preset.id.slice(0, 8) : ""),
    detail: roleLabel(preset.role),
  })),
);
const roleOptions = [
  { value: "superadmin", label: "超级管理员", detail: "全部权限" },
  { value: "admin", label: "管理员", detail: "全部服务器" },
  { value: "subadmin", label: "服务器管理员" },
];
const copyOptions = computed(() =>
  sourceAccounts.value.map((a) => ({
    value: a.username,
    label: a.username,
    detail: roleLabel(a.role),
    keywords: [a.qq, a.linkedTo].filter(Boolean).join(" "),
  })),
);
const scopeOptions = computed(() => [
  ...host.state.servers.map((s) => ({
    value: s.id,
    label: s.name || s.id,
    detail: (draft.value?.serverPermissions?.[s.id]?.length || 0) + " 项",
  })),
  ...assignedServerIds.value
    .filter((id) => !host.state.servers.some((s) => s.id === id))
    .map((id) => ({ value: id, label: id, detail: "已不可用" })),
]);
const selectedPreset = computed(() => sourcePresets.value.find((p) => p.id === presetDraft.value?.id));
const canExport = computed(() =>
  presetDraft.value?.overwrite
    ? canEditPresets.value && !!selectedPreset.value
    : !!presetDraft.value?.name.trim(),
);
const exportName = ref(null);
async function startExport(account) {
  presetDraft.value = {
    account,
    name: (account.name || account.username + "的权限").slice(0, 80),
    overwrite: false,
    id: "",
  };
  errorText.value = "";
  await nextTick();
  exportName.value?.select();
}
function openPassword(target) {
  passwordTarget.value = target || null;
  passwordOpen.value = true;
}
function canChangeLinked(account) {
  return (
    canManage.value &&
    host.state.user.usergroup === "superadmin" &&
    account?.qqPasswordAvailable &&
    host.canAction?.("accounts.qq-password") === true
  );
}
const currentLinked = computed(() =>
  host.state.user.linkedTo
    ? accounts.value.find((a) => a.username === host.state.user.username && canChangeLinked(a))
    : null,
);
const initialPermissions = ref(""),
  reuseNotice = ref("");
const permissionSnapshot = (state) =>
  JSON.stringify({
    name: state?.preset ? state.name.trim() : undefined,
    role: state?.role,
    groupId: state?.role === "subadmin" ? state.groupId : undefined,
    global: [...(state?.globalPermissions || [])].sort(),
    servers: Object.entries(state?.serverPermissions || {})
      .filter(([, values]) => values.length)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, values]) => [id, [...values].sort()]),
  });
const permissionChanged = computed(
  () => !!draft.value && permissionSnapshot(draft.value) !== initialPermissions.value,
);
function closeDraft() {
  if (busy.value) return;
  if (permissionChanged.value) {
    pendingAction.value = { action: "discard", target: draft.value };
    return;
  }
  draft.value = null;
}
const step = ref(1),
  source = ref("local");
const identityCheck = ref({ status: "idle", key: "", message: "" });
const qqSearch = ref(""),
  qqPage = ref(1),
  qqOptions = ref({ rows: [], total: 0, pageSize: 20 });
const qqLoading = ref(false),
  qqError = ref("");
let identityTimer,
  identityController,
  identityGeneration = 0;
let qqTimer,
  qqController,
  qqGeneration = 0;
const identityKey = computed(() =>
  !draft.value || draft.value.editing
    ? ""
    : JSON.stringify([source.value, source.value === "qq" ? draft.value.qq : draft.value.username.trim()]),
);
const identityAvailable = computed(
  () => identityCheck.value.status === "available" && identityCheck.value.key === identityKey.value,
);
const firstStepReady = computed(
  () => identityAvailable.value && (source.value === "qq" || !!draft.value?.password),
);
const selectedIdentity = ref(null);
function openCreate() {
  if (busy.value) return;
  step.value = 1;
  source.value = "local";
  selectedIdentity.value = null;
  qqSearch.value = "";
  qqPage.value = 1;
  qqOptions.value = { rows: [], total: 0, pageSize: 20 };
  qqError.value = "";
  errorText.value = "";
  permissionScope.value = "";
  switchSourceMode(sourcePresets.value.length > 0);
  draft.value = {
    username: "",
    password: "",
    qq: "",
    role: groupMode.value ? "subadmin" : "admin",
    groupId: "",
    serverId: "",
    globalPermissions: [],
    serverPermissions: {},
  };
  initialPermissions.value = permissionSnapshot(draft.value);
}
function changeSource(value) {
  if (busy.value || value === source.value || (value === "qq" && !data.value?.qqBindAvailable)) return;
  source.value = value;
  errorText.value = "";
}
function selectQq(record) {
  if (!record.available || busy.value) return;
  selectedIdentity.value = record;
  draft.value.qq = record.qq;
}
async function validateIdentity() {
  clearTimeout(identityTimer);
  identityController?.abort();
  const generation = ++identityGeneration,
    current = draft.value,
    key = identityKey.value;
  if (!key || (source.value === "qq" ? !current.qq : !current.username.trim())) {
    identityCheck.value = { status: "idle", key, message: "" };
    return null;
  }
  identityController = new AbortController();
  identityCheck.value = { status: "checking", key, message: "正在检查登录名…" };
  try {
    const result = await host.api("/api/auth/accounts/check", {
      method: "POST",
      signal: identityController.signal,
      json:
        source.value === "qq"
          ? { source: "qq", qq: current.qq }
          : { source: "local", username: current.username.trim() },
    });
    if (generation !== identityGeneration || current !== draft.value || key !== identityKey.value)
      return null;
    identityCheck.value = {
      status: result.available ? "available" : "unavailable",
      key,
      message: result.message,
    };
    if (result.available && source.value === "qq")
      selectedIdentity.value = {
        username: result.username,
        qq: result.qq,
        available: true,
      };
    return result;
  } catch (error) {
    if (generation === identityGeneration && current === draft.value && error.name !== "AbortError")
      identityCheck.value = {
        status: "unavailable",
        key,
        message: error.message,
      };
    return null;
  }
}
watch(
  identityKey,
  () => {
    clearTimeout(identityTimer);
    identityController?.abort();
    identityGeneration++;
    identityCheck.value = {
      status: "idle",
      key: identityKey.value,
      message: "",
    };
    errorText.value = "";
    if (identityKey.value && (source.value === "qq" ? draft.value.qq : draft.value.username.trim())) {
      identityCheck.value.status = "checking";
      identityCheck.value.message = "正在检查登录名…";
      identityTimer = setTimeout(validateIdentity, 300);
    }
  },
  { flush: "sync" },
);
async function loadQqOptions() {
  clearTimeout(qqTimer);
  qqController?.abort();
  const generation = ++qqGeneration;
  if (!draft.value || draft.value.editing || source.value !== "qq" || !data.value?.qqBindAvailable) {
    qqLoading.value = false;
    return;
  }
  qqController = new AbortController();
  qqLoading.value = true;
  qqError.value = "";
  try {
    const params = new URLSearchParams({
      keyword: qqSearch.value,
      page: qqPage.value,
    });
    const result = await host.api("/api/auth/accounts/qq-options?" + params, {
      signal: qqController.signal,
    });
    if (generation !== qqGeneration) return;
    qqOptions.value = result;
    if (result.available === false) {
      data.value.qqBindAvailable = false;
      draft.value.qq = "";
      selectedIdentity.value = null;
      qqError.value = "QQ 绑定插件已不可用，请切换为新建普通账户。";
    }
  } catch (error) {
    if (generation === qqGeneration && error.name !== "AbortError") qqError.value = error.message;
  } finally {
    if (generation === qqGeneration) qqLoading.value = false;
  }
}
watch(() => [source.value, !!draft.value && !draft.value.editing], loadQqOptions);
watch(qqSearch, () => {
  qqPage.value = 1;
  clearTimeout(qqTimer);
  qqController?.abort();
  qqGeneration++;
  qqTimer = setTimeout(loadQqOptions, 300);
});
watch(qqPage, loadQqOptions);
onUnmounted(() => {
  clearTimeout(identityTimer);
  clearTimeout(qqTimer);
  identityGeneration++;
  qqGeneration++;
  identityController?.abort();
  qqController?.abort();
});
const permissionsVisible = computed(
  () => !!draft.value && !assignOnly.value && (draft.value.editing || step.value === 2),
);
const assignedServerIds = computed(() => {
  if (!draft.value) return [];
  return Object.keys(draft.value.serverPermissions || {}).filter(
    (id) => draft.value.serverPermissions[id].length,
  );
});
const scopeLabel = computed(() =>
  draft.value?.role !== "subadmin"
    ? "全部服务器"
    : permissionScope.value
      ? serverName(permissionScope.value)
      : "全局模块",
);
const scopeHint = computed(() =>
  draft.value?.role !== "subadmin"
    ? "附加权限适用于全部服务器"
    : permissionScope.value
      ? "仅对所选服务器生效"
      : "分服权限请切换到对应服务器",
);
function grantLabel(item) {
  if (item.role === "superadmin") return "全部权限";
  const count = item.globalPermissions?.length || 0;
  if (item.role === "admin") return count ? "附加 " + count + " 项" : "角色默认";
  const total = Object.values(item.serverPermissions || {}).reduce((n, list) => n + list.length, 0);
  return "全局 " + count + " 项 · 分服 " + total + " 项";
}
function permissionStateSummary(state) {
  if (!state) return "";
  if (state.role === "superadmin") return "全部权限 · 全部服务器";
  const global = state.globalPermissions?.length || 0;
  if (state.role === "admin") return `全部服务器 · ${global} 项附加权限`;
  const servers = Object.values(state.serverPermissions || {}).filter((values) => values.length);
  return `全局 ${global} 项 · ${servers.length} 台服务器 / ${servers.reduce((sum, values) => sum + values.length, 0)} 项分服授权`;
}
const missingServerScope = computed(
  () =>
    draft.value?.role === "subadmin" &&
    catalog.value.modules.some(
      (item) => item.scope === "server" && draft.value.globalPermissions.includes(item.permission),
    ),
);
// Show split grants in the editor. Keep the stored value until this scope is edited.
const grantReplacements = computed(() => {
  const modules = catalog.value.modules;
  const byPermission = new Map(modules.map(m => [m.permission, m]));
  const replacements = new Map();
  for (const m of modules) {
    if (!m.legacy || !Array.isArray(m.replacedBy) || !m.replacedBy.length) continue;
    if (m.replacedBy.every(key => {
      const target = byPermission.get(key);
      return target && target.owner === m.owner && target.scope === m.scope &&
        !target.legacy && !target.superadminOnly && target.grantable !== false;
    })) replacements.set(m.permission, m.replacedBy);
  }
  return replacements;
});
const selectedPermissions = computed({
  get: () =>
    [...new Set((!draft.value ? [] : permissionScope.value && draft.value.role === "subadmin"
      ? draft.value.serverPermissions[permissionScope.value] || []
      : draft.value.globalPermissions).flatMap(p => grantReplacements.value.get(p) || [p]))],
  set: (values) => {
    if (permissionScope.value && draft.value.role === "subadmin") {
      if (values.length) draft.value.serverPermissions[permissionScope.value] = values;
      else delete draft.value.serverPermissions[permissionScope.value];
    } else draft.value.globalPermissions = values;
  },
});
const scopeModules = computed(() =>
  catalog.value.modules.filter(
    (item) =>
      !grantReplacements.value.has(item.permission) && (draft.value?.role !== "subadmin" ||
      (permissionScope.value
        ? (item.serverScoped ?? item.scope === "server")
        : item.scope === "global" || draft.value.globalPermissions.includes(item.permission))),
  ),
);
watch(
  () => draft.value?.role,
  () => {
    permissionScope.value = "";
  },
);
watch(missingServerScope, (missing) => {
  if (!missing && errorText.value === "请将全局列表中的服务器模块移至具体服务器，或取消这些授权。")
    errorText.value = "";
});
const unavailableGrants = computed(() =>
  selectedPermissions.value.filter(
    (permission) =>
      !scopeModules.value.some(
        (module) => module.permission === permission && !module.superadminOnly && module.grantable !== false,
      ),
  ),
);
function togglePermission(permission, enabled) {
  const values = new Set(selectedPermissions.value);
  enabled ? values.add(permission) : values.delete(permission);
  selectedPermissions.value = [...values];
}
function editPreset(preset = { name: "", role: "subadmin" }) {
  if (!groupMode.value && !canEditPresets.value) return;
  openEditor({ ...preset, preset: true });
}
function openEditor(account) {
  permissionScope.value = "";
  switchSourceMode(sourcePresets.value.length > 0);
  draft.value = {
    ...account,
    globalPermissions: [...(account.globalPermissions || [])],
    serverPermissions: JSON.parse(JSON.stringify(account.serverPermissions || {})),
    editing: true,
  };
  initialPermissions.value = permissionSnapshot(draft.value);
  errorText.value = "";
}
const { data, loading, error, refresh } = useResource((signal) =>
  canManage.value
    ? Promise.all([
        host.api("/api/auth/accounts", { signal }),
        host.api("/api/auth/permissions", { signal }),
        host.api("/api/auth/permission-presets", { signal }),
      ]).then(([accounts, permissions, saved]) => {
        catalog.value = permissions;
        presets.value = saved.presets || [];
        return accounts;
      })
    : Promise.resolve({ accounts: [] }),
);
const accountSearch = ref("");
const accountPage = ref(1);
const accountPageSize = ref(10);
const accounts = computed(() => data.value?.accounts || []);
const showPresets = ref(false);
const initial = (name) => Array.from(name || "?")[0].toUpperCase();
const avatarHue = (name) => Array.from(name).reduce((n, c) => (n * 31 + c.codePointAt(0)) % 360, 0);
watch(showPresets, () => {
  if (showPresets.value) memberFilter.value = "";
  accountSearch.value = "";
  accountPage.value = 1;
});
const filteredRows = computed(() => {
  const query = accountSearch.value.trim().toLocaleLowerCase();
  if (showPresets.value)
    return definitions.value.filter((item) => item.name.toLocaleLowerCase().includes(query));
  return accounts.value.filter(
    (account) =>
      (!memberFilter.value || memberFilter.value === account.groupId) &&
      [account.username, account.linkedTo, account.qq, groupById.value.get(account.groupId)?.name].some(
        (value) =>
          String(value || "")
            .toLocaleLowerCase()
            .includes(query),
      ),
  );
});
const visibleRows = computed(() =>
  filteredRows.value.slice(
    (accountPage.value - 1) * accountPageSize.value,
    accountPage.value * accountPageSize.value,
  ),
);
watch([accountSearch, accountPageSize], () => {
  accountPage.value = 1;
});
watch(
  () => filteredRows.value.length,
  (total) => {
    accountPage.value = Math.min(accountPage.value, Math.max(1, Math.ceil(total / accountPageSize.value)));
  },
);
function roleLabel(role) {
  return (
    {
      superadmin: "超级管理员",
      admin: "管理员",
      subadmin: "服务器管理员",
    }[role] || role
  );
}
function serverName(id) {
  return host.state.servers.find((server) => server.id === id)?.name || id;
}
function accountScope(account) {
  if (["superadmin", "admin"].includes(account.role || account.usergroup)) return ["全部服务器"];
  const ids = Object.keys(account.serverPermissions || {}).filter(
    (id) => account.serverPermissions[id].length,
  );
  return ids.map(serverName);
}
function applyPermissionState(state) {
  if (!state || busy.value) return;
  draft.value.role = state.role;
  draft.value.globalPermissions = [...(state.globalPermissions || [])];
  draft.value.serverPermissions = JSON.parse(JSON.stringify(state.serverPermissions || {}));
  permissionScope.value = "";
  reuseNotice.value = `已载入${state.username ? "「" + state.username + "」的权限" : "预设「" + state.name + "」"}，保存后生效。`;
  errorText.value = "";
}
async function savePreset() {
  if (busy.value || !canExport.value) return;
  const { account, overwrite, name } = presetDraft.value;
  const target = overwrite ? selectedPreset.value : null;
  busy.value = true;
  errorText.value = "";
  try {
    if (target) {
      await host.api("/api/auth/permission-presets/" + encodeURIComponent(target.id), {
        method: "PUT",
        json: {
          name: target.name,
          role: account.role,
          globalPermissions: account.globalPermissions || [],
          serverPermissions: account.serverPermissions || {},
        },
      });
    } else {
      await host.api("/api/auth/permission-presets", {
        method: "POST",
        json: account.id
          ? {
              name: name.trim(),
              role: account.role,
              globalPermissions: account.globalPermissions,
              serverPermissions: account.serverPermissions,
            }
          : { username: account.username, name: name.trim() },
      });
    }
    host.state.notice = target ? "已覆盖预设「" + target.name + "」" : "已保存预设「" + name.trim() + "」";
    presetDraft.value = null;
    await refresh();
  } catch (error) {
    errorText.value = error.message;
  } finally {
    busy.value = false;
  }
}
async function save() {
  if (incompleteAssignment.value) return;
  if (draft.value?.preset && !groupMode.value && !canEditPresets.value) {
    errorText.value = presetUpgrade;
    return;
  }
  if (busy.value || (draft.value.preset && !draft.value.name.trim())) return;
  if (permissionsVisible.value && missingServerScope.value) {
    errorText.value = "请将全局列表中的服务器模块移至具体服务器，或取消这些授权。";
    return;
  }
  busy.value = true;
  errorText.value = "";
  try {
    const editing = draft.value.editing;
    if (!editing) {
      const check = await validateIdentity();
      if (!check?.available || !firstStepReady.value) {
        step.value = 1;
        errorText.value = check?.message || "请先完成登录身份与基础权限组的配置";
        return;
      }
    }
    const grants = {
      role: draft.value.role,
      globalPermissions: draft.value.role === "superadmin" ? [] : draft.value.globalPermissions,
      serverPermissions: draft.value.role === "subadmin" ? draft.value.serverPermissions : {},
    };
    if (draft.value.preset) {
      const { id, name } = draft.value;
      const response = await host.api(
        (groupMode.value ? "/api/auth/permission-groups" : "/api/auth/permission-presets") +
          (id ? "/" + encodeURIComponent(id) : ""),
        {
          method: id ? "PUT" : "POST",
          json: {
            name: name.trim(),
            ...grants,
            ...(groupMode.value && id ? { revision: draft.value.revision } : {}),
          },
        },
      );
      const saved = groupMode.value ? response.group : response.preset;
      draft.value = null;
      if (!name.toLowerCase().includes(accountSearch.value.trim().toLowerCase())) accountSearch.value = "";
      await refresh();
      const index = filteredRows.value.findIndex((item) => item.id === saved.id);
      if (index >= 0) accountPage.value = Math.floor(index / accountPageSize.value) + 1;
      return;
    }
    const payload = {
      ...(assignOnly.value
        ? {
            role: draft.value.role,
            ...(assignment.value
              ? { groupId: assignment.value.id, groupRevision: assignment.value.revision }
              : {}),
          }
        : { ...grants, serverId: draft.value.serverId }),
      ...(editing
        ? { username: draft.value.username }
        : source.value === "qq"
          ? { source: "qq", qq: draft.value.qq }
          : {
              source: "local",
              username: draft.value.username.trim(),
              password: draft.value.password,
            }),
    };
    await host.api("/api/auth/accounts" + (editing ? "/" + encodeURIComponent(payload.username) : ""), {
      method: editing ? "PUT" : "POST",
      json: payload,
    });
    draft.value = null;
    memberFilter.value = "";
    await refresh();
  } catch (err) {
    errorText.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function submitDraft() {
  if (busy.value) return;
  if (assignOnly.value || draft.value.editing || step.value === 2 || draft.value.role === "superadmin")
    return save();
  busy.value = true;
  try {
    const check = await validateIdentity();
    if (!check?.available || !firstStepReady.value) {
      errorText.value = check?.message || "请先完成登录身份与基础权限组的配置";
      return;
    }
    step.value = 2;
    await nextTick();
    document.querySelector('[data-account-step="permissions"]')?.focus();
  } finally {
    busy.value = false;
  }
}
function finishAction() {
  const { action } = pendingAction.value;
  pendingAction.value = null;
  if (action === "discard") draft.value = null;
  else refresh();
}
</script>
<template>
  <div class="accounts-card">
    <section class="current-account" aria-label="当前登录账户">
      <AccountWindow />
      <div class="profile-copy">
        <span class="eyebrow">当前登录</span>
        <div class="current-account-name">
          <strong>{{ host.state.user.username }}</strong>
          <span class="role-badge" :data-role="host.state.user.usergroup">{{
            roleLabel(host.state.user.usergroup)
          }}</span>
        </div>
        <p v-if="!canManage">{{ accountScope(host.state.user).join("、") || "未授权服务器" }}</p>
        <p v-if="host.state.user.linkedTo && !currentLinked">请通过 QQ 或游戏修改密码</p>
      </div>
      <button
        v-if="!host.state.user.linkedTo || currentLinked"
        class="my-password-button"
        @click="openPassword(currentLinked)"
      >
        <NavIcon name="key" />修改我的密码
      </button>
    </section>
    <section v-if="canManage" class="account-list" aria-label="账户管理">
      <div class="accounts-toolbar">
        <div
          class="directory-tabs"
          :class="{ 'presets-active': showPresets }"
          role="group"
          aria-label="管理内容"
        >
          <button :aria-pressed="!showPresets" @click="showPresets = false">
            <NavIcon name="users" />账户<span>{{ accounts.length }}</span>
          </button>
          <button :aria-pressed="showPresets" @click="showPresets = true">
            <NavIcon name="layers" />{{ groupMode ? "权限组" : "权限预设"
            }}<span>{{ definitions.length }}</span>
          </button>
        </div>
        <div class="accounts-toolbar-actions">
          <label class="directory-search">
            <NavIcon name="search" />
            <input
              v-model="accountSearch"
              type="search"
              :aria-label="showPresets ? (groupMode ? '搜索权限组' : '搜索预设') : '搜索账户'"
              :placeholder="
                showPresets ? (groupMode ? '搜索权限组名称' : '搜索预设名称') : '搜索用户名、玩家名或 QQ'
              "
            />
          </label>
          <button
            class="primary"
            :disabled="showPresets && !groupMode && !canEditPresets"
            @click="showPresets ? editPreset() : openCreate()"
          >
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
              <path
                d="M8 2v12M2 8h12"
                fill="none"
                stroke="currentColor"
                stroke-width="1.7"
                stroke-linecap="round"
              />
            </svg>
            {{ showPresets ? (groupMode ? "新建权限组" : "新建预设") : "创建账户" }}
          </button>
        </div>
      </div>
      <p v-if="showPresets && !groupMode && !canEditPresets" class="preset-note" role="status">
        {{ presetUpgrade }}
      </p>
      <p v-else-if="showPresets && !groupMode && presets.length" class="preset-note">
        修改预设不会更改已授权账户。
      </p>
      <button
        v-if="!showPresets && memberFilter"
        class="member-filter"
        @click="memberFilter = ''"
        aria-label="清除成员筛选"
      >
        <NavIcon name="layers" />{{ groupById.get(memberFilter)?.name }} ·
        {{ membersOf(memberFilter).length }} 人 ×
      </button>
      <UiResource :loading="loading" :error="error" @retry="refresh">
        <table
          class="accounts-table"
          :class="{ 'preset-table': showPresets }"
          :aria-label="showPresets ? (groupMode ? '权限组列表' : '权限预设列表') : '账户列表'"
        >
          <thead>
            <tr>
              <th scope="col">{{ showPresets ? (groupMode ? "权限组名称" : "预设名称") : "用户名" }}</th>
              <th scope="col">{{ groupMode ? (showPresets ? "成员" : "身份 / 权限组") : "基础权限组" }}</th>
              <th scope="col">管理范围</th>
              <th scope="col">{{ showPresets ? "授权明细" : "QQ 绑定" }}</th>
              <th scope="col" class="account-actions-heading">操作</th>
            </tr>
          </thead>
          <tbody :key="showPresets">
            <tr
              v-for="(item, index) in visibleRows"
              :key="showPresets ? item.id : item.username"
              :style="{ '--row-delay': Math.min(index, 5) * 16 + 'ms' }"
            >
              <td class="account-username">
                <div class="account-name">
                  <span v-if="showPresets" class="row-avatar preset-icon"><NavIcon name="layers" /></span>
                  <span
                    v-else
                    class="row-avatar"
                    aria-hidden="true"
                    :data-letter="initial(item.username)"
                    :style="{ '--hue': avatarHue(item.username) }"
                  ></span>
                  <strong>{{ showPresets ? item.name : item.username }}</strong>
                  <span v-if="!showPresets && item.username === host.state.user.username" class="self-badge"
                    >本人</span
                  >
                </div>
              </td>
              <td v-if="groupMode && showPresets" data-label="成员">
                <button
                  class="member-count"
                  :aria-label="(canMoveMembers ? '管理 ' : '查看 ') + item.name + ' 的成员'"
                  :disabled="!canMoveMembers && !membersOf(item.id).length"
                  @click="canMoveMembers ? (managingGroup = item) : viewMembers(item.id)"
                >
                  <NavIcon name="users" /><template v-if="canMoveMembers">管理成员</template
                  ><span>{{ membersOf(item.id).length }}{{ canMoveMembers ? "" : " 人" }}</span>
                </button>
              </td>
              <td v-else-if="groupMode && item.groupId" data-label="权限组">
                <span class="member-group"
                  ><NavIcon name="layers" />{{ groupById.get(item.groupId)?.name }}</span
                >
              </td>
              <td v-else :data-label="groupMode ? '身份' : '基础权限组'">
                <span class="role-badge" :data-role="item.role" :title="item.role">{{
                  roleLabel(item.role)
                }}</span>
              </td>
              <td data-label="管理范围">
                <div v-if="accountScope(item).length" class="server-tags">
                  <span v-for="(name, index) in accountScope(item)" :key="index" class="server-tag">{{
                    name
                  }}</span>
                </div>
                <span v-else class="account-muted">{{
                  item.globalPermissions?.length ? "仅全局模块" : "未授权服务器"
                }}</span>
              </td>
              <td v-if="showPresets" data-label="授权明细">{{ grantLabel(item) }}</td>
              <td v-else data-label="QQ 绑定">
                <div v-if="item.linkedTo" class="bound-player">
                  {{ item.linkedTo }}<small>QQ {{ item.qq || "未提供" }}</small>
                </div>
                <span v-else class="account-muted">未绑定</span>
              </td>
              <td class="account-actions-cell">
                <div class="account-row-actions">
                  <button
                    class="edit-permissions-button"
                    :disabled="showPresets && !groupMode && !canEditPresets"
                    :aria-label="
                      showPresets
                        ? (groupMode ? '编辑权限组 ' : '编辑预设 ') + item.name
                        : '编辑 ' + item.username + (groupMode ? ' 的身份' : ' 的权限')
                    "
                    @click="showPresets ? editPreset(item) : openEditor(item)"
                  >
                    <svg
                      v-if="!(groupMode && showPresets)"
                      viewBox="0 0 24 24"
                      width="15"
                      height="15"
                      aria-hidden="true"
                    >
                      <path
                        d="m15 5 4 4M4 20l4.6-.9L21 6.7a1.4 1.4 0 0 0 0-2L19.3 3a1.4 1.4 0 0 0-2 0L4.9 15.4Z"
                        fill="none"
                        stroke="currentColor"
                        stroke-width="1.8"
                        stroke-linejoin="round"
                      />
                    </svg>
                    {{
                      groupMode
                        ? showPresets
                          ? "编辑权限"
                          : "调整身份"
                        : showPresets
                          ? "编辑预设"
                          : "编辑权限"
                    }}
                  </button>
                  <button
                    v-if="groupMode ? showPresets : !showPresets"
                    class="row-tool"
                    title="导出为预设"
                    :aria-label="'将 ' + (item.name || item.username) + ' 的权限存为预设'"
                    :disabled="busy"
                    @click="startExport(item)"
                  >
                    <NavIcon name="layers" /><span>保存权限预设</span>
                  </button>
                  <template v-if="!showPresets">
                    <button
                      class="row-tool"
                      :disabled="busy || (item.linkedTo && !canChangeLinked(item))"
                      :aria-label="
                        (canChangeLinked(item) ? '修改' : '重置') + ' ' + item.username + ' 的密码'
                      "
                      :title="
                        !item.linkedTo
                          ? '重置密码'
                          : canChangeLinked(item)
                            ? '修改绑定密码'
                            : '请检查 QQ 绑定或更新账户核心'
                      "
                      @click="
                        item.linkedTo
                          ? openPassword(item)
                          : (pendingAction = { action: 'reset', target: item })
                      "
                    >
                      <NavIcon name="key" /><span>{{ canChangeLinked(item) ? "修改密码" : "重置密码" }}</span>
                    </button>
                  </template>
                  <button
                    class="row-tool danger"
                    :disabled="
                      busy ||
                      (groupMode && showPresets && !!membersOf(item.id).length) ||
                      (!showPresets && item.username === host.state.user.username)
                    "
                    :aria-label="
                      showPresets
                        ? (groupMode ? '删除权限组 ' : '删除预设 ') + item.name
                        : '删除账户 ' + item.username
                    "
                    :title="
                      showPresets
                        ? groupMode
                          ? membersOf(item.id).length
                            ? '请先转移组内成员'
                            : '删除权限组'
                          : '删除预设'
                        : item.username === host.state.user.username
                          ? '不能删除当前账户'
                          : '删除账户'
                    "
                    @click="
                      pendingAction = {
                        action: showPresets ? (groupMode ? 'group' : 'preset') : 'remove',
                        target: item,
                      }
                    "
                  >
                    <svg
                      viewBox="0 0 24 24"
                      width="16"
                      height="16"
                      fill="none"
                      stroke="currentColor"
                      stroke-width="1.7"
                      stroke-linecap="round"
                      stroke-linejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg
                    ><span>删除</span>
                  </button>
                </div>
              </td>
            </tr>
            <tr v-if="!visibleRows.length">
              <td colspan="5" class="accounts-empty">
                {{
                  accountSearch.trim()
                    ? "没有匹配的结果"
                    : showPresets
                      ? groupMode
                        ? "暂无权限组"
                        : "暂无预设"
                      : "暂无账户"
                }}
              </td>
            </tr>
          </tbody>
        </table>
        <div class="accounts-pagination">
          <div class="accounts-page-options">
            <span>{{ accountSearch.trim() ? "匹配" : "共" }} {{ filteredRows.length }} 条</span>
            <label
              >每页<UiSelect
                v-model="accountPageSize"
                :label="showPresets ? '每页预设数' : '每页账户数'"
                :options="[10, 20, 50].map((size) => ({ value: size, label: size + ' 条' }))"
            /></label>
          </div>
          <UiPager v-model:page="accountPage" :total="filteredRows.length" :size="accountPageSize" />
        </div>
      </UiResource>
    </section>
  </div>
  <UiModal
    v-if="draft"
    :title="
      draft.preset
        ? groupMode
          ? draft.id
            ? '编辑权限组'
            : '新建权限组'
          : draft.id
            ? '编辑权限预设'
            : '新建权限预设'
        : draft.editing
          ? groupMode
            ? '调整身份'
            : '编辑权限'
          : '创建账户'
    "
    :contained="permissionsVisible"
    :close-on-backdrop="!busy && !permissionChanged"
    @close="closeDraft"
    ><form class="account-form" :class="{ 'details-form': permissionsVisible }" @submit.prevent="submitDraft">
      <div v-if="!draft.editing && !groupMode" class="account-steps" aria-label="创建步骤">
        <span :class="{ active: step === 1 }" :aria-current="step === 1 ? 'step' : undefined"
          >1 · 账户信息</span
        >
        <span
          v-if="draft.role !== 'superadmin'"
          :class="{ active: step === 2 }"
          :aria-current="step === 2 ? 'step' : undefined"
          >2 · 权限配置</span
        >
        <span v-else class="step-note">超级管理员无需配置详细权限</span>
      </div>
      <fieldset v-if="draft.editing || step === 1" class="identity-fields" :disabled="busy">
        <template v-if="!draft.editing">
          <div class="account-source" role="group" aria-label="账户创建方式">
            <button
              type="button"
              :aria-pressed="source === 'local'"
              :class="{ active: source === 'local' }"
              @click="changeSource('local')"
            >
              <strong>新建普通账户</strong><small>设置独立的用户名和密码</small>
            </button>
            <button
              type="button"
              :aria-pressed="source === 'qq'"
              :class="{ active: source === 'qq' }"
              :disabled="!data?.qqBindAvailable"
              @click="changeSource('qq')"
            >
              <strong>QQ 绑定账户</strong
              ><small>{{ data?.qqBindAvailable ? "使用玩家名或 QQ 号登录" : "插件未启用" }}</small>
            </button>
          </div>
          <template v-if="source === 'local'">
            <label
              >用户名<input v-model="draft.username" aria-label="用户名" required autocomplete="off"
            /></label>
            <p class="identity-status" :class="identityCheck.status" role="status" aria-live="polite">
              {{ identityCheck.message || "不区分大小写" }}
            </p>
            <label
              >密码<input
                v-model="draft.password"
                aria-label="密码"
                type="password"
                required
                autocomplete="new-password"
            /></label>
          </template>
          <template v-else>
            <label
              >选择 QQ 绑定账户<input
                v-model="qqSearch"
                aria-label="搜索 QQ 绑定"
                placeholder="搜索玩家名或 QQ 号"
                autocomplete="off"
            /></label>
            <p v-if="qqLoading" role="status">正在读取 QQ 绑定…</p>
            <div v-if="qqError" class="error" role="alert">
              {{ qqError }}
              <button v-if="data?.qqBindAvailable" type="button" @click="loadQqOptions">重试</button>
            </div>
            <div class="qq-options" role="group" aria-label="QQ 绑定账户">
              <button
                v-for="record in qqOptions.rows"
                :key="record.qq"
                type="button"
                class="qq-option"
                :class="{ selected: draft.qq === record.qq }"
                :aria-pressed="draft.qq === record.qq"
                :disabled="!record.available || qqLoading"
                @click="selectQq(record)"
              >
                <span
                  ><strong>{{ record.username }}</strong
                  ><small>QQ {{ record.qq }}</small></span
                >
                <span v-if="!record.available" class="error">{{ record.reason }}</span>
                <span v-else>{{ draft.qq === record.qq ? "已选择" : "选择" }}</span>
              </button>
            </div>
            <p v-if="!qqLoading && !qqError && !qqOptions.rows.length" class="muted">
              {{ qqSearch ? "没有匹配的 QQ 绑定账户。" : "尚无 QQ 绑定，请先到 QQ 绑定中添加。" }}
            </p>
            <div v-if="qqOptions.total > qqOptions.pageSize" class="wizard-actions">
              <button type="button" :disabled="qqPage <= 1 || qqLoading" @click="qqPage--">上一页</button>
              <span>第 {{ qqPage }} 页 · 共 {{ qqOptions.total }} 条</span>
              <button
                type="button"
                :disabled="qqPage * qqOptions.pageSize >= qqOptions.total || qqLoading"
                @click="qqPage++"
              >
                下一页
              </button>
            </div>
            <p v-if="selectedIdentity" class="identity-summary">
              登录方式：<strong>{{ selectedIdentity.username }}</strong> 或
              <strong>{{ selectedIdentity.qq }}</strong
              >，使用绑定密码。
            </p>
            <p
              v-if="draft.qq"
              class="identity-status"
              :class="identityCheck.status"
              role="status"
              aria-live="polite"
            >
              {{ identityCheck.message }}
            </p>
          </template>
        </template>
        <label v-else-if="draft.preset"
          >{{ groupMode ? "权限组名称" : "预设名称"
          }}<input
            v-model="draft.name"
            :aria-label="groupMode ? '权限组名称' : '预设名称'"
            maxlength="80"
            required
            :placeholder="groupMode ? '例如，周末值班' : '输入预设名称'"
        /></label>
        <div v-else class="editing-identity">
          <span>账户</span><strong>{{ draft.username }}</strong
          ><small v-if="draft.linkedTo">QQ 绑定 · {{ draft.linkedTo }}</small>
        </div>
        <div v-if="groupMode && draft.preset" class="group-impact">
          <NavIcon name="users" />
          <div>
            <strong>{{ membersOf(draft.id).length }} 名成员</strong>
            <small>{{
              membersOf(draft.id).length
                ? "保存后同步更新所有成员权限"
                : canMoveMembers
                  ? "保存后可批量添加成员"
                  : "保存后可在账户列表分配成员"
            }}</small>
          </div>
        </div>
        <div v-else-if="assignOnly" class="assignment">
          <label
            >身份<UiSelect
              v-model="draft.role"
              label="身份"
              :disabled="busy"
              :options="[...roleOptions].reverse()"
          /></label>
          <label v-if="draft.role === 'subadmin'"
            >权限组<UiSelect
              v-model="draft.groupId"
              label="权限组"
              placeholder="选择权限组"
              search-label="搜索权限组"
              :options="groupOptions"
              :disabled="busy"
          /></label>
          <div class="assignment-scope">
            <NavIcon :name="draft.role === 'subadmin' ? 'layers' : 'shield'" />
            <div v-if="assignment">
              <strong>{{ permissionStateSummary(assignment) }}</strong
              ><small v-if="accountScope(assignment).length">{{ accountScope(assignment).join("、") }}</small>
            </div>
            <div v-else-if="draft.role === 'subadmin'">
              {{ groups.length ? "权限随所选的组同步更新" : "请先在权限组页新建一个组" }}
            </div>
            <div v-else>
              {{
                draft.role === "superadmin"
                  ? "全部权限，包括账户和权限组管理"
                  : "管理全部服务器，使用管理员默认权限"
              }}
            </div>
          </div>
          <p v-if="original?.role === 'admin' && original.globalPermissions?.length" class="scope-warning">
            {{ draft.role === "admin" ? "保留历史附加权限" : "切换身份将清除历史附加权限" }}（{{
              original.globalPermissions.length
            }}
            项）
          </p>
          <p
            v-if="original?.role === 'subadmin' && assignment && original.groupId !== assignment.id"
            class="scope-warning"
          >
            保存后将按新组授权，原组权限不再保留。
          </p>
        </div>
        <div v-else class="base-role">
          <label
            >角色<UiSelect v-model="draft.role" label="基础权限组" :disabled="busy" :options="roleOptions"
          /></label>
        </div>
      </fieldset>
      <template v-if="permissionsVisible">
        <div v-if="!draft.editing" class="identity-summary">
          <h3 data-account-step="permissions" tabindex="-1">详细权限</h3>
          <p>
            {{
              source === "qq" ? selectedIdentity?.username + " / QQ " + selectedIdentity?.qq : draft.username
            }}
            · {{ roleLabel(draft.role) }}
          </p>
        </div>
        <div class="permissions-stage">
          <section
            v-if="!groupMode || sourcePresets.length || sourceAccounts.length"
            class="permission-reuse"
            aria-label="复制权限或应用预设"
          >
            <div class="reuse-modes" role="group" aria-label="权限来源">
              <button
                type="button"
                :aria-pressed="fromPreset"
                :disabled="busy"
                @click="!fromPreset && switchSourceMode(true)"
              >
                <NavIcon name="layers" />权限预设
              </button>
              <button
                type="button"
                :aria-pressed="!fromPreset"
                :disabled="busy"
                @click="fromPreset && switchSourceMode(false)"
              >
                <NavIcon name="users" />从账户复制
              </button>
            </div>
            <UiSelect
              :key="fromPreset ? 'presets' : 'accounts'"
              v-model="reuseId"
              hide-detail
              :label="fromPreset ? '权限预设' : '复制权限来源'"
              :placeholder="
                fromPreset
                  ? sourcePresets.length
                    ? '选择预设'
                    : '暂无权限预设'
                  : sourceAccounts.length
                    ? '选择来源账户'
                    : '暂无可用账户'
              "
              :search-label="fromPreset ? '搜索预设名称' : '搜索账户、玩家名或 QQ'"
              :options="fromPreset ? presetOptions : copyOptions"
              :disabled="busy"
              @update:model-value="reuseNotice = ''"
            />
            <button
              class="reuse-apply primary"
              type="button"
              :disabled="busy || !reuseSource"
              :aria-label="fromPreset ? '应用预设' : '复制权限'"
              @click="applyPermissionState(reuseSource)"
            >
              {{ fromPreset ? "应用" : "复制" }}<NavIcon name="arrow-right" />
            </button>
            <p v-if="reuseNotice" class="reuse-line applied" role="status">
              <span aria-hidden="true">✓</span>{{ reuseNotice }}
            </p>
            <div v-else-if="reuseSource" class="reuse-line" role="status">
              <span class="reuse-role">{{ roleLabel(reuseSource.role) }}</span>
              <span>{{ permissionStateSummary(reuseSource) }}</span>
              <span class="reuse-effect">{{ groupMode ? "仅替换组内权限" : "将替换当前角色和授权" }}</span>
            </div>
          </section>
          <div v-if="draft.role === 'subadmin'" class="scope-selector">
            <button
              type="button"
              class="global-scope-button"
              :aria-pressed="!permissionScope"
              :disabled="busy"
              @click="permissionScope = ''"
            >
              全局模块 <span>{{ draft.globalPermissions.length }}</span>
            </button>
            <nav v-if="assignedServerIds.length" class="scope-shortcuts" aria-label="已配置服务器权限">
              <button
                v-for="id in assignedServerIds"
                :key="id"
                type="button"
                :aria-pressed="permissionScope === id"
                :disabled="busy"
                @click="permissionScope = id"
              >
                {{ serverName(id) }} <span>{{ draft.serverPermissions[id]?.length || 0 }}</span>
              </button>
            </nav>
            <label
              ><UiSelect
                v-model="permissionScope"
                label="授权位置"
                :disabled="busy"
                placeholder="选择服务器"
                search-label="搜索服务器"
                :options="scopeOptions"
            /></label>
          </div>
          <p v-if="missingServerScope" class="scope-warning" role="alert">
            当前全局列表含服务器模块，请先取消它们，再到具体服务器中授权。
          </p>
          <p v-else-if="draft.role === 'admin'" class="all-servers">
            角色自带基础权限，可为全部服务器附加授权。
          </p>
          <p
            v-if="draft.role === 'admin' && Object.keys(draft.serverPermissions || {}).length"
            class="scope-warning"
          >
            保存后会清除原单服授权，附加权限将对全部服务器生效。
          </p>
          <p v-if="draft.unresolvedPermissions?.length" class="scope-warning">
            旧授权待核对：{{ draft.unresolvedPermissions.join("、") }}。这些记录不会自动生效。
          </p>
          <PermissionEditor
            v-if="draft.role !== 'superadmin'"
            v-model="selectedPermissions"
            :modules="scopeModules"
            :role="draft.role"
            :disabled="busy"
            :scope-label="scopeLabel"
            :scope-hint="scopeHint"
          />
          <div v-else class="superadmin-summary">
            <NavIcon name="shield" /><strong>拥有全部服务器的所有权限</strong>
          </div>
          <details v-if="draft.role !== 'superadmin' && unavailableGrants.length" class="legacy-grants">
            <summary>未生效或位置错误的旧授权（{{ unavailableGrants.length }}）</summary>
            <p>这些权限已失效或不适用于当前位置。</p>
            <div v-for="permission in unavailableGrants" :key="permission">
              <span>{{ permission }}</span
              ><button type="button" :disabled="busy" @click="togglePermission(permission, false)">
                移除旧记录
              </button>
            </div>
          </details>
        </div>
      </template>
      <p
        v-if="!groupMode && !draft.editing && step === 1 && draft.role === 'superadmin'"
        class="identity-summary"
      >
        该账户将拥有所有服务器的全部权限。
      </p>
      <footer class="account-footer">
        <p v-if="errorText" class="error" role="alert">{{ errorText }}</p>
        <p v-if="permissionsVisible" class="permission-summary" aria-live="polite">
          {{ permissionStateSummary(draft)
          }}<span v-if="permissionChanged" class="unsaved-indicator"> · 未保存</span>
        </p>
        <div class="wizard-actions">
          <button type="button" :disabled="busy" @click="closeDraft">取消</button>
          <button
            v-if="!draft.editing && step === 2"
            type="button"
            :disabled="busy"
            @click="
              step = 1;
              errorText = '';
            "
          >
            上一步
          </button>
          <button
            type="submit"
            class="primary"
            :disabled="
              busy ||
              (!draft.editing && !firstStepReady) ||
              (draft.preset && (!draft.name.trim() || (draft.id && !permissionChanged))) ||
              incompleteAssignment ||
              (assignOnly && draft.editing && !permissionChanged) ||
              (permissionsVisible && missingServerScope)
            "
          >
            {{
              busy
                ? "正在处理…"
                : assignOnly
                  ? draft.editing
                    ? "保存身份"
                    : "创建账户"
                  : draft.preset
                    ? groupMode
                      ? "保存权限组"
                      : "保存预设"
                    : draft.editing
                      ? "保存权限"
                      : step === 1 && draft.role !== "superadmin"
                        ? "下一步"
                        : "创建账户"
            }}
          </button>
        </div>
      </footer>
    </form></UiModal
  >
  <AccountDialog
    v-if="presetDraft"
    title="导出为预设"
    :subtitle="
      (presetDraft.account.name || presetDraft.account.username) + ' · ' + roleLabel(presetDraft.account.role)
    "
    icon="layers"
    :busy="busy"
    :disabled="!canExport"
    :submit-label="presetDraft.overwrite ? '确认覆盖' : '保存预设'"
    @close="presetDraft = null"
    @submit="savePreset"
  >
    <div class="preset-export">
      <div
        v-if="canEditPresets && sourcePresets.length"
        class="export-mode"
        role="group"
        aria-label="保存方式"
      >
        <button
          v-for="mode in [false, true]"
          :key="String(mode)"
          type="button"
          :aria-pressed="presetDraft.overwrite === mode"
          :disabled="busy"
          @click="
            presetDraft.overwrite = mode;
            errorText = '';
          "
        >
          {{ mode ? "覆盖已有" : "新建预设" }}
        </button>
      </div>
      <label v-if="!presetDraft.overwrite"
        >预设名称
        <input
          ref="exportName"
          v-model="presetDraft.name"
          aria-label="预设名称"
          placeholder="输入预设名称"
          maxlength="80"
          required
          :disabled="busy"
          @input="errorText = ''"
        />
      </label>
      <label v-else
        >目标预设
        <UiSelect
          v-model="presetDraft.id"
          label="目标预设"
          :disabled="busy"
          placeholder="选择要覆盖的预设"
          search-label="搜索预设名称"
          :options="presetOptions"
          @update:model-value="errorText = ''"
        />
      </label>
      <div class="export-summary" aria-live="polite">
        <div v-if="presetDraft.overwrite && selectedPreset">
          <span>原权限</span>
          <strong>{{ roleLabel(selectedPreset.role) }} · {{ grantLabel(selectedPreset) }}</strong>
        </div>
        <div>
          <span>{{ presetDraft.overwrite ? "覆盖后" : "授权内容" }}</span>
          <strong
            >{{ presetDraft.overwrite ? roleLabel(presetDraft.account.role) + " · " : ""
            }}{{ grantLabel(presetDraft.account) }}</strong
          >
        </div>
      </div>
      <p v-if="errorText" class="error" role="alert">{{ errorText }}</p>
      <p v-else-if="presetDraft.overwrite && selectedPreset">
        将替换「{{ selectedPreset.name }}」的角色与权限，已授权账户不受影响。
      </p>
    </div>
  </AccountDialog>
  <ChangePasswordModal
    v-if="passwordOpen"
    :target="passwordTarget"
    @close="
      passwordOpen = false;
      passwordTarget = null;
    "
  />
  <GroupMembersDialog
    v-if="managingGroup && canManage"
    :group="managingGroup"
    :groups="groups"
    :accounts="accounts"
    @close="managingGroup = null"
    @updated="membersUpdated"
  />
  <AccountActionDialog
    v-if="pendingAction"
    v-bind="pendingAction"
    @close="pendingAction = null"
    @done="finishAction"
  />
</template>

<style scoped>
.accounts-card {
  container: account-management / inline-size;
  min-width: 0;
}
.current-account,
.account-list {
  background: var(--surface);
  border: 1px solid var(--border);
  box-shadow: 0 5px 22px #07071d08;
  border-radius: 16px;
}
.current-account {
  display: flex;
  align-items: center;
  gap: 16px;
  position: relative;
  isolation: isolate;
  overflow: hidden;
  padding: 24px 30px;
  min-height: 152px;
  color: #f7f8ff;
  background: radial-gradient(ellipse at 58% 90%, #22244b, #0a1127 66%, #0b1021);
  border-color: color-mix(in srgb, var(--accent) 32%, var(--border));
  box-shadow:
    0 5px 16px #09092516,
    inset 0 0 0 4px #9eb1ff0d;
}
.current-account::before,
.current-account::after {
  content: "";
  position: absolute;
  pointer-events: none;
  border-radius: inherit;
  inset: 0;
}
.current-account::before {
  z-index: -1;
  background:
    linear-gradient(100deg, #11152df2, #11152d9e 21%, transparent 45%, transparent 67%, #17133091),
    linear-gradient(115deg, #abbdff12 0%, transparent 33%, #c4e2ff0a 33.2%, transparent 44%);
  box-shadow:
    inset 0 1px 1px #d6dcff59,
    inset 0 -1px 1px #9d94ff50;
}
.current-account::after {
  inset: 5px;
  border-radius: 12px;
  box-shadow:
    inset 0 4px 10px #0104178a,
    0 1px 1px #d0ddff2b;
}
.current-account .eyebrow,
.current-account .profile-copy p {
  color: #bdc8e5;
}
.current-account .role-badge {
  color: #d0ccff;
  background: #a99bff24;
  box-shadow: inset 0 0 0 1px #c4bbff2e;
}
.current-account .role-badge::before {
  background: #b3acff;
  box-shadow: 0 0 8px #a392ff;
}
.row-avatar {
  display: grid;
  place-items: center;
  flex: none;
  font-weight: 600;
}
.profile-copy {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.profile-copy p,
.eyebrow,
.account-muted,
.bound-player small {
  color: var(--subtle);
  font-size: 12px;
  margin: 0;
}
.current-account-name,
.account-name,
.accounts-toolbar,
.directory-tabs,
.accounts-toolbar-actions,
.accounts-pagination,
.accounts-page-options,
.account-row-actions,
.accounts-card button,
.server-tags {
  display: flex;
  align-items: center;
  gap: 8px;
}
.current-account-name {
  line-height: 1.4;
  flex-wrap: wrap;
  gap: 4px 12px;
  margin-top: 2px;
}
.current-account-name strong {
  font-size: 26px;
  letter-spacing: -0.4px;
}
.accounts-card button {
  justify-content: center;
  white-space: nowrap;
}
.accounts-card .nav-icon {
  width: 16px;
  height: 16px;
}
.current-account .my-password-button {
  border-color: #d1dcff40;
  color: #f1f2ff;
  background: linear-gradient(115deg, #cccfff21, #8b90dd14), #151a3670;
  backdrop-filter: blur(14px);
  box-shadow:
    inset 0 1px #ffffff16,
    0 4px 16px #0002;
  border-radius: 11px;
  padding: 10px 16px;
}
.current-account .my-password-button:hover:not(:disabled) {
  border-color: #c3cdff88;
  background: #938aff36;
  box-shadow: 0 0 20px #907aff30;
}
.role-badge,
.self-badge {
  display: inline-flex;
  align-items: center;
  justify-self: start;
  gap: 7px;
  font-size: 12px;
  font-weight: 500;
  padding: 3px 10px;
  line-height: 1.55;
  border-radius: 99px;
  white-space: nowrap;
  color: var(--role-color, var(--accent));
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.role-badge::before {
  content: "";
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: currentColor;
}
.role-badge[data-role="admin"] {
  --role-color: var(--cyan);
}
.role-badge[data-role="subadmin"] {
  --role-color: var(--ok);
}
.self-badge {
  padding: 1px 6px;
  border-radius: 5px;
  font-size: 11px;
  color: var(--muted);
}
.account-list {
  margin-top: 20px;
  overflow: hidden;
}
.accounts-toolbar,
.accounts-pagination {
  justify-content: space-between;
  padding: 18px 22px;
  gap: 14px;
}
.preset-note {
  margin: -4px 22px 14px;
  color: var(--muted);
  font-size: 12px;
}
.accounts-toolbar .directory-tabs {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  position: relative;
  isolation: isolate;
  gap: 2px;
  padding: 4px;
  background: var(--input);
  border-radius: 11px;
  border: 1px solid var(--border-light);
}
.directory-tabs::before {
  content: "";
  position: absolute;
  z-index: -1;
  inset: 4px auto 4px 4px;
  width: calc(50% - 5px);
  border-radius: 8px;
  background: var(--surface-raised);
  box-shadow:
    0 1px 4px #0001,
    inset 0 0 0 1px var(--border);
}
.directory-tabs.presets-active::before {
  transform: translateX(calc(100% + 2px));
}
.directory-tabs button {
  padding: 6px 13px;
  border: 0;
  color: var(--muted);
  background: transparent;
}
.directory-tabs button[aria-pressed="true"] {
  color: var(--accent);
  font-weight: 600;
}
@media (prefers-reduced-motion: no-preference) {
  .directory-tabs::before {
    transition: transform 220ms var(--ease-out);
  }
  .accounts-table tbody tr {
    animation: account-row-in 190ms var(--ease-out) var(--row-delay, 0ms) backwards;
  }
  .accounts-card button:not(:disabled):active,
  .scope-selector button:not(:disabled):active {
    transform: scale(0.97);
  }
  .accounts-card button,
  .scope-selector button {
    transition:
      transform 120ms ease-out,
      color 150ms,
      background-color 150ms,
      border-color 150ms,
      box-shadow 150ms;
  }
}
@keyframes account-row-in {
  from {
    opacity: 0;
    transform: translateY(5px);
  }
}
.directory-tabs span {
  border-radius: 6px;
  min-width: 20px;
  padding: 0 5px;
  font-size: 11px;
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.accounts-toolbar-actions {
  gap: 12px;
}
.accounts-toolbar-actions button {
  padding: 8px 16px;
  border-radius: 9px;
}
label.directory-search {
  position: relative;
  margin: 0;
  min-width: 0;
  flex: 1;
}
.directory-search .nav-icon {
  position: absolute;
  left: 12px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--subtle);
}
.directory-search input {
  width: 240px;
  padding-left: 36px;
  border-radius: 9px;
}
.accounts-table {
  table-layout: fixed;
}
.accounts-table :is(th, td) {
  padding: 15px 12px;
  overflow-wrap: anywhere;
}
.accounts-table th {
  font-size: 12px;
  font-weight: 500;
  padding-block: 11px;
  border-block: 1px solid var(--border-light);
}
.accounts-table :is(th, td):first-child {
  padding-left: 24px;
}
.accounts-table :is(th, td):last-child {
  padding-right: 22px;
}
.accounts-table th:nth-child(1) {
  width: 24%;
}
.accounts-table th:nth-child(2) {
  width: 16%;
  min-width: 116px;
}
.accounts-table th:nth-child(4) {
  width: 18%;
}
.accounts-table .account-actions-heading {
  width: 222px;
  text-align: right;
  padding-right: 32px;
}
.preset-table th:nth-child(2) {
  min-width: 145px;
}
.member-count {
  white-space: nowrap;
}
.member-count span {
  padding: 0 5px;
  border-radius: 6px;
  background: color-mix(in srgb, var(--accent) 10%, transparent);
  font-variant-numeric: tabular-nums;
}
.preset-table .account-actions-heading {
  width: 200px;
}
.account-name {
  gap: 10px;
}
.account-name strong {
  font-size: 14px;
  font-weight: 600;
}
.row-avatar {
  width: 34px;
  height: 34px;
  border-radius: 11px;
  color: color-mix(in srgb, hsl(var(--hue) 75% 60%) 60%, var(--text));
  background: color-mix(in srgb, currentColor 13%, transparent);
  font-size: 14px;
}
.row-avatar::before {
  content: attr(data-letter);
}
.preset-icon {
  color: var(--accent);
}
.preset-icon::before {
  content: none;
}
.server-tags {
  flex-wrap: wrap;
  gap: 4px 8px;
}
.server-tag {
  color: var(--muted);
}
.server-tag:not(:last-child)::after {
  content: " /";
  color: var(--subtle);
}
.bound-player small {
  display: block;
}
.account-row-actions {
  justify-content: flex-end;
  gap: 3px;
}
.account-row-actions button {
  gap: 6px;
  height: 32px;
}
.preset-table .account-row-actions button {
  flex-shrink: 0;
}
.account-row-actions .edit-permissions-button {
  padding-block: 0;
  line-height: 1.25;
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 8%, transparent);
  border-color: transparent;
  margin-right: 4px;
}
.account-row-actions .row-tool {
  width: 32px;
  padding: 0;
  color: var(--subtle);
  border-color: transparent;
  background: transparent;
}
.account-row-actions .row-tool:hover:not(:disabled) {
  color: var(--accent);
  border-color: transparent;
}
.account-row-actions button.danger:hover:not(:disabled) {
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
}
.row-tool span {
  position: absolute;
  clip-path: inset(50%);
  width: 1px;
  height: 1px;
  overflow: hidden;
}
.accounts-table .accounts-empty {
  padding: 54px 12px;
  text-align: center;
  color: var(--muted);
}
.accounts-pagination {
  border-top: 1px solid var(--border-light);
  font-size: 12px;
  color: var(--muted);
  padding-block: 14px;
}
.accounts-pagination :deep(.ui-pager) {
  margin: 0;
  gap: 12px;
}
.accounts-page-options {
  gap: 16px;
}
.accounts-page-options label {
  display: flex;
  align-items: center;
  margin: 0;
}
.accounts-page-options :deep(.ui-select),
.accounts-pagination :deep(button) {
  min-height: 32px;
  font-size: 12px;
  padding: 5px 10px;
  background: transparent;
}
@container account-management (max-width: 935px) {
  .accounts-table th:nth-child(1) {
    width: 21%;
  }
  .accounts-table th:nth-child(2) {
    width: 128px;
  }
  .accounts-table th:nth-child(4) {
    width: 16%;
  }
  .accounts-table :is(th, td) {
    padding-inline: 7px;
  }
  .accounts-table :is(th, td):first-child {
    padding-left: 16px;
  }
  .accounts-table :is(th, td):last-child {
    padding-right: 14px;
  }
  .account-name {
    gap: 6px;
  }
  .directory-search input {
    width: 210px;
  }
}
@container account-management (max-width: 760px) {
  .preset-note {
    margin-inline: 14px;
  }
  .accounts-toolbar {
    align-items: stretch;
    flex-direction: column;
    padding: 14px;
  }
  .directory-search input {
    width: 100%;
  }
  .accounts-table,
  .accounts-table tbody {
    display: block;
  }
  .accounts-table thead {
    display: none;
  }
  .accounts-table tr {
    display: grid;
    grid-template-columns: 1fr auto;
    align-items: center;
    border-top: 1px solid var(--border);
    padding: 16px;
    gap: 10px;
  }
  .accounts-table tr td,
  .accounts-table tr td:first-child,
  .accounts-table tr td:last-child {
    display: block;
    min-width: 0;
    padding: 0;
    border: 0;
  }
  .accounts-table tr td:nth-child(n + 3),
  .accounts-table .accounts-empty {
    grid-column: 1/-1;
  }
  .accounts-table tr td:nth-child(3),
  .accounts-table tr td:nth-child(4) {
    display: grid;
    grid-template-columns: 66px 1fr;
    align-items: baseline;
  }
  .accounts-table td:nth-child(3)::before,
  .accounts-table td:nth-child(4)::before {
    content: attr(data-label);
    font-size: 12px;
    color: var(--subtle);
  }
  .bound-player small {
    display: inline;
    margin-left: 8px;
  }
  .account-row-actions {
    gap: 8px;
  }
  .account-row-actions .edit-permissions-button {
    margin-right: auto;
  }
  .account-row-actions .row-tool {
    width: 36px;
    height: 36px;
    border: 1px solid var(--border-light);
  }
  .accounts-toolbar-actions {
    gap: 8px;
  }
}
@container account-management (max-width: 520px) {
  .current-account {
    padding: 19px 20px;
    flex-direction: column;
    align-items: flex-start;
    justify-content: center;
    gap: 12px;
  }
  .current-account::before {
    background: linear-gradient(90deg, #11152dfc, #11152dcb 36%, transparent 73%);
  }
  .profile-copy {
    flex: none;
    width: 61%;
  }
  .current-account-name {
    gap: 4px 8px;
  }
  .current-account-name strong {
    font-size: 20px;
  }
  .current-account .my-password-button {
    padding: 7px 12px;
    font-size: 12px;
  }
  .accounts-pagination {
    padding: 12px;
    flex-wrap: wrap;
    justify-content: center;
  }
  .accounts-pagination :deep(.ui-pager),
  .accounts-page-options {
    width: 100%;
    justify-content: space-between;
  }
  .directory-tabs button {
    padding-inline: 5px;
    gap: 6px;
  }
  .account-list {
    margin-top: 12px;
  }
  .accounts-toolbar-actions button {
    padding-inline: 10px;
  }
  .accounts-table tr {
    padding: 14px;
  }
  .role-badge {
    padding-inline: 7px;
    font-size: 11px;
  }
  .account-name {
    flex-wrap: wrap;
  }
  .account-name strong {
    min-width: 0;
  }
}

:global(.ui-modal:has(> .account-form:not(.details-form))) {
  width: min(520px, 100%);
}
.preset-export {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 18px;
  margin-bottom: 24px;
}
.export-mode {
  display: grid;
  grid-template-columns: 1fr 1fr;
  padding: 4px;
  border-radius: 13px;
  border: 1px solid var(--border);
  background: var(--input);
}
.export-mode button {
  padding: 8px 4px;
  border-radius: 9px;
  border: 1px solid transparent;
  color: var(--muted);
  background: transparent;
  font-size: 14px;
  box-shadow: none;
}
.export-mode button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--accent) 14%, var(--surface-solid));
  border-color: color-mix(in srgb, var(--accent) 24%, transparent);
  color: var(--accent);
  box-shadow: 0 2px 6px #0001;
  font-weight: 600;
}
.preset-export label {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
}
.preset-export input,
.preset-export :deep(.ui-select) {
  width: 100%;
  min-width: 0;
  height: 46px;
  margin: 0;
  border-radius: 11px;
  font-size: 14px;
  text-overflow: ellipsis;
}
.export-summary {
  padding: 13px 14px;
  background: color-mix(in srgb, var(--accent) 7%, transparent);
  border-radius: 11px;
}
.export-summary div {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 5px 10px;
  color: var(--muted);
  font-size: 13px;
}
.export-summary div + div {
  border-top: 1px solid var(--border);
  margin-top: 10px;
  padding-top: 10px;
}
.export-summary strong {
  font-weight: 500;
}
.export-summary div:last-child strong {
  color: var(--text);
}
.preset-export p {
  color: var(--muted);
  font-size: 13px;
  line-height: 1.6;
  margin: -5px 0 0;
  overflow-wrap: anywhere;
}
.preset-export p.error {
  color: var(--danger);
}
.account-steps,
.wizard-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}
.account-steps {
  margin-bottom: 20px;
  color: var(--muted);
  font-size: 0.9rem;
}
.account-steps .active {
  color: var(--accent);
  font-weight: 600;
}
.step-note {
  font-size: 0.85rem;
}
.account-source {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
  margin-bottom: 20px;
}
.account-source button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  text-align: left;
  white-space: normal;
  padding: 14px;
  min-height: 70px;
}
.account-source button.active,
.qq-option.selected {
  border-color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--surface));
}
.account-source small,
.qq-option small {
  display: block;
  color: var(--muted);
  font-weight: normal;
}
.account-form,
.account-form > * {
  min-width: 0;
}
:global(.ui-modal-contained:has(> .account-form)) {
  width: min(1000px, 100%);
  height: min(860px, 94dvh);
  max-height: 94dvh;
}
.editing-identity {
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 2px;
  overflow-wrap: anywhere;
}
.editing-identity > span,
.editing-identity > small {
  color: var(--muted);
  font-size: 12px;
}
.editing-identity > strong {
  font-size: 16px;
  font-weight: 600;
}
.identity-fields,
.permissions-stage {
  border: 0;
  padding: 0;
  margin: 0;
  min-width: 0;
}
.base-role {
  border-top: 1px solid var(--border);
  padding-top: 16px;
  margin-top: 20px;
}
.identity-status {
  margin-top: -8px;
  font-size: 12px;
  min-height: 1.5em;
  color: var(--muted);
}
.identity-status.available {
  color: var(--ok);
}
.identity-status.unavailable {
  color: var(--danger);
}
.identity-summary {
  border: 1px solid var(--border);
  border-radius: 8px;
  padding: 12px;
  overflow-wrap: anywhere;
}
.qq-options {
  display: grid;
  gap: 8px;
  max-height: 280px;
  overflow: auto;
}
.qq-option {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 12px;
  text-align: left;
  white-space: normal;
}
.qq-option:disabled {
  opacity: 0.75;
}
.qq-option .error {
  flex-basis: 55%;
  font-size: 0.85rem;
}
.wizard-actions {
  justify-content: flex-end;
  margin-top: 18px;
}
.wizard-actions > .primary {
  min-width: 132px;
}
.details-form {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
}
.details-form > .identity-fields {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  margin-bottom: 10px;
  flex-shrink: 0;
}
.details-form .identity-fields label {
  margin: 0;
  min-width: 0;
}
.details-form .base-role {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(120px, 1fr));
  gap: 10px;
  padding: 0;
  border: 0;
  margin: 0;
}
.details-form > .identity-summary {
  padding: 0;
  border: 0;
  margin-bottom: 12px;
  flex-shrink: 0;
}
.details-form > .identity-summary h3 {
  display: inline;
  margin: 0 10px 0 0;
  font-size: 15px;
}
.details-form > .identity-summary p {
  display: inline;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.details-form .account-steps {
  margin-bottom: 12px;
  flex-shrink: 0;
}
.permissions-stage {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior: contain;
}
.permission-reuse {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  flex: none;
  gap: 10px;
  padding: 10px;
  border-radius: 15px;
  background: linear-gradient(
    110deg,
    color-mix(in srgb, var(--primary) 10%, var(--surface-solid)),
    color-mix(in srgb, var(--primary) 4%, var(--surface-solid))
  );
  border: 1px solid color-mix(in srgb, var(--accent) 22%, var(--border));
}
.reuse-modes {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  padding: 3px;
  gap: 2px;
  border-radius: 11px;
  background: color-mix(in srgb, var(--input) 80%, transparent);
  border: 1px solid var(--border-light);
}
.reuse-modes button,
.reuse-apply {
  display: inline-flex;
  justify-content: center;
  align-items: center;
  gap: 7px;
  font-size: 13px;
  white-space: nowrap;
}
.reuse-modes button {
  background: transparent;
  color: var(--muted);
  padding: 0 12px;
  height: 34px;
  border-color: transparent;
}
.reuse-modes button[aria-pressed="true"] {
  background: color-mix(in srgb, var(--primary) 16%, var(--surface-solid));
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 26%, transparent);
  box-shadow: 0 2px 6px #0001;
  font-weight: 600;
}
.permission-reuse .nav-icon {
  width: 16px;
  height: 16px;
}
.permission-reuse :deep(.ui-select),
.permission-reuse .reuse-apply {
  height: 42px;
  border-radius: 10px;
}
.permission-reuse .reuse-apply {
  padding: 0 18px;
}
.reuse-line {
  grid-column: 1 / -1;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 5px 10px;
  margin: 0;
  color: var(--muted);
  font-size: 12px;
  padding: 0 4px;
  overflow-wrap: anywhere;
}
.reuse-role {
  color: var(--accent);
  font-weight: 600;
}
.reuse-effect {
  margin-inline-start: auto;
}
.reuse-line.applied {
  color: var(--ok);
}
@media (max-width: 710px) {
  .permission-reuse {
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
    padding: 8px;
  }
  .reuse-modes {
    grid-column: 1 / -1;
  }
  .reuse-modes button,
  .permission-reuse .reuse-apply {
    padding: 0 8px;
  }
  .reuse-effect {
    margin-inline-start: 0;
  }
}
.scope-selector {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  min-width: 0;
}
.scope-selector > label {
  margin: 0 0 0 auto;
  flex: 0 1 235px;
  min-width: 0;
}
.scope-selector :deep(.ui-select) {
  width: 100%;
}
.scope-selector button:not(.ui-select) {
  flex-shrink: 0;
  border-color: transparent;
  background: var(--surface-raised);
}
.global-scope-button span,
.scope-shortcuts button span {
  color: var(--muted);
  margin-left: 4px;
  font-variant-numeric: tabular-nums;
}
.global-scope-button[aria-pressed="true"],
.scope-shortcuts button[aria-pressed="true"] {
  border-color: var(--accent);
  color: var(--accent);
  background: color-mix(in srgb, var(--accent) 10%, var(--input));
}
.scope-shortcuts {
  display: flex;
  align-items: center;
  gap: 6px;
  overflow-x: auto;
  min-width: 0;
  scrollbar-width: thin;
}
.scope-shortcuts button {
  flex-shrink: 0;
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  padding: 8px 12px;
}
.superadmin-summary {
  display: grid;
  place-content: center;
  justify-items: center;
  gap: 14px;
  text-align: center;
  flex: 1;
  padding: 24px 12px;
  color: var(--muted);
}
.superadmin-summary strong {
  color: var(--accent);
  font-size: 18px;
}
.unsaved-indicator {
  color: var(--warn);
}
.all-servers {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.scope-warning {
  flex-shrink: 0;
  margin: 0;
  border-radius: 7px;
  padding: 8px 10px;
  color: var(--warn);
  background: color-mix(in srgb, var(--warn) 9%, var(--surface-solid));
  font-size: 12px;
  max-height: 72px;
  overflow: auto;
}
.legacy-grants {
  flex-shrink: 0;
  font-size: 12px;
  color: var(--muted);
  max-height: 100px;
  overflow: auto;
}
.legacy-grants summary {
  cursor: pointer;
}
.legacy-grants > div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  align-items: center;
  padding: 5px 0;
}
.legacy-grants span {
  overflow-wrap: anywhere;
}
.account-footer {
  flex-shrink: 0;
}
.details-form .account-footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  margin-top: 14px;
  padding-top: 12px;
  border-top: 1px solid var(--border);
}
.permission-summary {
  margin: 0;
  color: var(--muted);
  font-size: 12px;
}
.account-footer > .error {
  width: 100%;
  margin: 0;
}
.details-form .wizard-actions {
  margin-top: 0;
  justify-content: flex-end;
}
@media (max-width: 600px) {
  .qq-option {
    flex-wrap: wrap;
  }
  .qq-option .error {
    flex-basis: 100%;
  }
  .details-form > .identity-fields {
    gap: 8px;
  }
  .editing-identity > strong {
    font-size: 14px;
  }
  .editing-identity > small {
    display: none;
  }
  .scope-shortcuts {
    display: none;
  }
  .scope-selector > label {
    flex: 1;
  }
  .account-form .base-role :deep(.ui-select) {
    padding-inline: 5px;
  }
  .details-form .identity-fields input {
    padding-inline: 8px;
  }
  .wizard-actions {
    gap: 6px;
  }
  .wizard-actions > .primary {
    min-width: 92px;
  }
  .details-form .permission-summary {
    width: 100%;
  }
  .account-source {
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }
  .account-source button {
    padding: 10px;
  }
  :global(.ui-modal:has(> .account-form)) {
    padding: 16px;
  }
  :global(.ui-backdrop:has(.account-form)) {
    padding: 8px;
  }
}
@media (max-width: 600px), (max-height: 700px) {
  .details-form {
    display: block;
    overflow-y: auto;
    scrollbar-width: thin;
    padding-right: 3px;
    overscroll-behavior: contain;
  }
  .permissions-stage {
    display: flex;
    flex: none;
    overflow: visible;
  }
  .permissions-stage > :deep(.permission-editor) {
    flex: none;
    height: clamp(320px, 48dvh, 470px);
    min-height: 320px;
  }
  .details-form .account-footer {
    position: sticky;
    bottom: -1px;
    z-index: 2;
    background: var(--surface-solid);
    box-shadow: 0 -8px 16px var(--surface-solid);
    padding: 10px 0 1px;
  }
  .permission-summary {
    text-align: left;
  }
  .details-form .wizard-actions {
    margin-left: auto;
  }
}
fieldset input[type="checkbox"] {
  width: auto;
  flex-shrink: 0;
}
.assignment {
  display: grid;
  gap: 16px;
  margin: 18px 0 22px;
}
.assignment label {
  display: grid;
  gap: 7px;
  margin: 0;
  min-width: 0;
}
.assignment :deep(.ui-select) {
  width: 100%;
  min-height: 44px;
}
.assignment-scope,
.group-impact {
  display: flex;
  align-items: center;
  gap: 11px;
  border-radius: 12px;
  background: color-mix(in srgb, var(--accent) 7%, var(--surface));
  padding: 12px 14px;
  color: var(--text);
  font-size: 13px;
  overflow-wrap: anywhere;
}
.assignment-scope small,
.group-impact small {
  display: block;
  color: var(--muted);
  margin-top: 3px;
  font-size: 12px;
}
.assignment-scope svg,
.group-impact svg,
.member-group svg,
.member-count svg,
.member-filter svg {
  color: var(--accent);
  width: 17px;
  height: 17px;
  flex: none;
}
.group-impact {
  align-self: end;
  padding: 6px 12px;
}
.member-group,
.member-count,
.member-filter {
  display: inline-flex;
  gap: 6px;
  align-items: center;
  padding: 5px 9px;
  font-size: 13px;
  border-radius: 9px;
  background: color-mix(in srgb, var(--accent) 9%, transparent);
  color: var(--accent);
  max-width: 100%;
  overflow-wrap: anywhere;
}
.member-filter {
  margin: 0 0 10px;
}
@media (max-width: 600px) {
  .group-impact {
    font-size: 12px;
  }
  .group-impact svg {
    display: none;
  }
  .group-impact small {
    font-size: 11px;
  }
}
</style>
