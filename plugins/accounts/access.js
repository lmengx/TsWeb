// Module permissions authorize both UI features and their backend routes.
export default {
  "owner": "accounts",
  "version": 2,
  "modules": [
    {
      "id": "accounts.self",
      "permission": "accounts.ui.self",
      "title": "个人账户",
      "roles": [
        "superadmin",
        "admin",
        "subadmin",
        "custom"
      ],
      "scope": "global",
      "requires": [
        "accounts.post.auth.change.password",
        "accounts.ui.context"
      ],
      "grantable": false
    },
    {
      "id": "accounts.manage",
      "permission": "accounts.ui.manage",
      "title": "账户与授权管理",
      "roles": [
        "superadmin"
      ],
      "scope": "global",
      "superadminOnly": true,
      "requires": [
        "accounts.get.auth.accounts",
        "accounts.post.auth.accounts",
        "accounts.delete.auth.accounts.username",
        "accounts.put.auth.accounts.username",
        "accounts.post.auth.accounts.username.reset.password",
        "accounts.qq-password",
        "accounts.permissions",
        "accounts.identity.check",
        "accounts.identity.qq-options",
        "accounts.presets.list",
        "accounts.presets.save",
        "accounts.presets.update",
        "accounts.presets.delete",
        "accounts.groups.create",
        "accounts.groups.update",
        "accounts.groups.delete",
        "accounts.groups.members"
      ]
    }
  ],
  "actions": [
    {
      "id": "accounts.get.auth.get.server.key",
      "method": "GET",
      "path": "/api/auth/get-server-key",
      "public": true
    },
    {
      "id": "accounts.post.auth.login",
      "method": "POST",
      "path": "/api/auth/login",
      "public": true
    },
    {
      "id": "accounts.post.auth.create.admin",
      "method": "POST",
      "path": "/api/auth/create-admin",
      "public": true
    },
    {
      "id": "accounts.post.auth.change.password",
      "method": "POST",
      "path": "/api/auth/change-password",
      "scope": "global",
      "module": "accounts.self"
    },
    {
      "id": "accounts.get.auth.accounts",
      "method": "GET",
      "path": "/api/auth/accounts",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.post.auth.accounts",
      "method": "POST",
      "path": "/api/auth/accounts",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.delete.auth.accounts.username",
      "method": "DELETE",
      "path": "/api/auth/accounts/:username",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.put.auth.accounts.username",
      "method": "PUT",
      "path": "/api/auth/accounts/:username",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.post.auth.accounts.username.reset.password",
      "method": "POST",
      "path": "/api/auth/accounts/:username/reset-password",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.qq-password",
      "method": "POST",
      "path": "/api/auth/accounts/:username/qq-password",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.get.setup.check",
      "method": "GET",
      "path": "/api/setup/check",
      "public": true
    },
    {
      "id": "accounts.permissions",
      "method": "GET",
      "path": "/api/auth/permissions",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.ui.context",
      "method": "POST",
      "path": "/api/ui/context",
      "scope": "global",
      "module": "accounts.self"
    },
    {
      "id": "accounts.identity.check",
      "method": "POST",
      "path": "/api/auth/accounts/check",
      "module": "accounts.manage",
      "scope": "global"
    },
    {
      "id": "accounts.identity.qq-options",
      "method": "GET",
      "path": "/api/auth/accounts/qq-options",
      "module": "accounts.manage",
      "scope": "global"
    },
    {
      "id": "accounts.groups.create",
      "method": "POST",
      "path": "/api/auth/permission-groups",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.groups.update",
      "method": "PUT",
      "path": "/api/auth/permission-groups/:id",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.groups.members",
      "method": "POST",
      "path": "/api/auth/permission-groups/:id/members",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.groups.delete",
      "method": "DELETE",
      "path": "/api/auth/permission-groups/:id",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.presets.list",
      "method": "GET",
      "path": "/api/auth/permission-presets",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.presets.save",
      "method": "POST",
      "path": "/api/auth/permission-presets",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.presets.update",
      "method": "PUT",
      "path": "/api/auth/permission-presets/:id",
      "scope": "global",
      "module": "accounts.manage"
    },
    {
      "id": "accounts.presets.delete",
      "method": "DELETE",
      "path": "/api/auth/permission-presets/:id",
      "scope": "global",
      "module": "accounts.manage"
    }
  ],
  "features": [
    {
      "id": "accounts:self",
      "module": "accounts.self",
      "requires": [
        "accounts.post.auth.change.password"
      ]
    },
    {
      "id": "accounts:manage",
      "module": "accounts.manage",
      "requires": [
        "accounts.get.auth.accounts",
        "accounts.post.auth.accounts",
        "accounts.delete.auth.accounts.username",
        "accounts.put.auth.accounts.username",
        "accounts.post.auth.accounts.username.reset.password",
        "accounts.permissions",
        "accounts.identity.check",
        "accounts.identity.qq-options",
        "accounts.presets.list",
        "accounts.presets.save",
        "accounts.presets.update",
        "accounts.presets.delete",
        "accounts.groups.create",
        "accounts.groups.update",
        "accounts.groups.delete",
        "accounts.groups.members"
      ]
    }
  ]
}
