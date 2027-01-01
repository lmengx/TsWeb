// Module permissions authorize both UI features and their backend routes.
export default {
  "owner": "registry",
  "version": 2,
  "modules": [
    {
      "id": "registry.common",
      "permission": "registry.module.common",
      "title": "插件界面发现",
      "roles": [
        "superadmin",
        "admin",
        "subadmin",
        "custom"
      ],
      "scope": "global",
      "requires": [
        "registry.get.plugins"
      ],
      "grantable": false
    },
    {
      "id": "registry.manage",
      "permission": "registry.module.manage",
      "title": "插件安装与管理",
      "roles": [
        "superadmin"
      ],
      "scope": "global",
      "requires": [
        "registry.get.plugins.available",
        "registry.post.plugins.install",
        "registry.post.plugins.name.enable",
        "registry.post.plugins.name.disable",
        "registry.post.plugins.name.deploy",
        "registry.post.plugins.name.undeploy",
        "registry.get.plugins.servers.serverId",
        "registry.delete.plugins.name"
      ]
    }
  ],
  "actions": [
    {
      "id": "registry.get.plugins",
      "method": "GET",
      "path": "/api/plugins",
      "scope": "global",
      "module": "registry.common"
    },
    {
      "id": "registry.get.plugins.available",
      "method": "GET",
      "path": "/api/plugins/available",
      "scope": "global",
      "module": "registry.manage"
    },
    {
      "id": "registry.post.plugins.install",
      "method": "POST",
      "path": "/api/plugins/install",
      "scope": "global",
      "module": "registry.manage"
    },
    {
      "id": "registry.post.plugins.name.enable",
      "method": "POST",
      "path": "/api/plugins/:name/enable",
      "scope": "global",
      "module": "registry.manage"
    },
    {
      "id": "registry.post.plugins.name.disable",
      "method": "POST",
      "path": "/api/plugins/:name/disable",
      "scope": "global",
      "module": "registry.manage"
    },
    {
      "id": "registry.post.plugins.name.deploy",
      "method": "POST",
      "path": "/api/plugins/:name/deploy",
      "scope": "server",
      "module": "registry.manage"
    },
    {
      "id": "registry.post.plugins.name.undeploy",
      "method": "POST",
      "path": "/api/plugins/:name/undeploy",
      "scope": "server",
      "module": "registry.manage"
    },
    {
      "id": "registry.get.plugins.servers.serverId",
      "method": "GET",
      "path": "/api/plugins/servers/:serverId",
      "scope": "server",
      "serverParam": "serverId",
      "module": "registry.manage"
    },
    {
      "id": "registry.delete.plugins.name",
      "method": "DELETE",
      "path": "/api/plugins/:name",
      "scope": "global",
      "module": "registry.manage"
    }
  ],
  "features": []
}
