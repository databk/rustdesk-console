# 用户组接口说明

[English](user-groups-api.md) · **简体中文**

[项目首页](../README.zh-CN.md) · [完整运维手册](guide.zh-CN.md)

介绍用户组相关的接口用法、成员管理规则、地址簿授权优先级、升级时的自动处理逻辑，以及前端页面的配套功能。

> [!NOTE]
> 用户组（User Group）和设备组（Device Group）相互独立。每个用户有且只属于**一个**用户组；如果管理员或身份提供商没有指定用户组，系统会自动分配默认用户组（不可删除）。所有 `/api/user-groups` 接口均需已登录且具备对应的 RBAC 权限（`user_groups.view`、`user_groups.create`、`user_groups.edit`、`user_groups.delete` 或 `user_groups.membership`，系统所有者默认拥有全部权限）；NestJS 控制器代码里省略了全局 `/api` 前缀，下面的路径已全部补全。

---

## 请求准备与认证

先在终端导出 Console 地址与管理员登录令牌（JWT），后续 `curl` 命令均会携带 `-H "Authorization: Bearer $TOKEN"`，可直接复制执行：

```bash
export BASE_URL="http://<server-ip>:21114"
export TOKEN="<ADMIN_JWT_TOKEN>"
```

---

## 用户组增删改查

| 方法 | 路径 | 用途 |
| :--- | :--- | :--- |
| `GET` | `/api/user-groups?current=1&pageSize=20&search=term` | 分页查询用户组列表（支持关键字搜索） |
| `POST` | `/api/user-groups` | 创建用户组 |
| `PUT` | `/api/user-groups/:guid` | 修改组名和/或备注（字段均为可选） |
| `DELETE` | `/api/user-groups/:guid` | 删除非默认用户组（在同一事务内迁出成员并清理授权） |

- **命名规则**：组名自动去除首尾空格，判重时不区分大小写，同时保留原始输入的大小写用于显示。
- **默认组限制**：默认用户组可修改名称与备注，但不可删除。
- **单事务删除**：删除非默认用户组时，系统在同一数据库事务内将组内成员统一迁回默认用户组，并清理该组名下的地址簿授权规则。

<details>
<summary>可直接复制的 <code>curl</code> 命令与响应示例（用户组增删改查）</summary>

**查询用户组列表（`GET /api/user-groups`）**

```bash
curl -s "$BASE_URL/api/user-groups?current=1&pageSize=20&search=Operations" \
  -H "Authorization: Bearer $TOKEN"
```

预期响应：

```json
{
  "data": [
    {
      "guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
      "name": "Operations",
      "note": "Primary operators",
      "user_count": 12,
      "is_default": false,
      "created_at": "2026-07-15T12:00:00.000Z",
      "updated_at": "2026-07-15T12:00:00.000Z"
    }
  ],
  "total": 1
}
```

**创建用户组（`POST /api/user-groups`）**

```bash
curl -s -X POST "$BASE_URL/api/user-groups" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Operations", "note": "Primary operators"}'
```

预期响应：

```json
{
  "guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
  "name": "Operations",
  "note": "Primary operators",
  "user_count": 0,
  "is_default": false,
  "created_at": "2026-07-15T12:00:00.000Z",
  "updated_at": "2026-07-15T12:00:00.000Z"
}
```

**修改用户组（`PUT /api/user-groups/:guid`，字段均为可选）**

```bash
curl -s -X PUT "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Operations", "note": "Updated note"}'
```

预期响应：

```json
{
  "guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
  "name": "Operations",
  "note": "Updated note",
  "user_count": 12,
  "is_default": false,
  "created_at": "2026-07-15T12:00:00.000Z",
  "updated_at": "2026-07-15T12:05:00.000Z"
}
```

**删除非默认用户组（`DELETE /api/user-groups/:guid`）**

```bash
curl -s -X DELETE "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384" \
  -H "Authorization: Bearer $TOKEN"
```

预期响应：

```json
{
  "message": "User group deleted successfully",
  "moved_user_count": 4,
  "deleted_rule_count": 2
}
```

</details>

---

## 成员管理

| 方法 | 路径 | 用途 |
| :--- | :--- | :--- |
| `GET` | `/api/user-groups/:guid/users?current=1&pageSize=20&search=term` | 分页查看指定用户组的成员 |
| `POST` | `/api/user-groups/:guid/users` | 批量将用户移入目标用户组 |

- **整批校验、统一提交**：写入前校验所有传入的用户 GUID，全部通过后在同一事务内统一提交。
- **将成员移出用户组**：因每个用户均须归属一个用户组，如需将用户移出当前用户组，将其移入默认用户组即可。

<details>
<summary>可直接复制的 <code>curl</code> 命令与响应示例（成员管理）</summary>

**查看用户组成员（`GET /api/user-groups/:guid/users`）**

```bash
curl -s "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384/users?current=1&pageSize=20" \
  -H "Authorization: Bearer $TOKEN"
```

预期响应：

```json
{
  "data": [
    {
      "guid": "9c89174d-bc33-4139-b3c8-7c20ca26bebe",
      "name": "alice",
      "email": "alice@example.com",
      "note": "",
      "status": 1,
      "is_admin": false,
      "is_protected": false,
      "user_group_guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
      "user_group_name": "Operations"
    }
  ],
  "total": 1
}
```

**批量移动成员到目标用户组（`POST /api/user-groups/:guid/users`）**

```bash
curl -s -X POST "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384/users" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "user_guids": [
      "9c89174d-bc33-4139-b3c8-7c20ca26bebe",
      "f5d3e63a-d4e6-4c56-936f-a34ba7002c05"
    ]
  }'
```

预期响应：

```json
{
  "message": "User group members updated",
  "moved_user_count": 2
}
```

</details>

---

## 给用户指定用户组

- **管理员创建和邀请用户**：请求体可传可选字段 `user_group_guid`（不传时默认归入默认用户组）：

  ```json
  { "user_group_guid": "f2d89530-94d8-4ca9-9122-62c136d9a384" }
  ```

- **用户列表和详情响应**：会同时返回 `user_group_guid` 和 `user_group_name`：

  ```json
  {
    "user_group_guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
    "user_group_name": "Operations"
  }
  ```

- **自助注册与自动建号**：公开注册、初始化默认管理员、LDAP JIT 和 OIDC JIT 都会在内部统一归入默认用户组。

> [!NOTE]
> **已弃用的 `group_name` 字段**：创建与邀请接口目前仍兼容接收旧字段 `group_name`，但传入后会被忽略。由于旧版接口仍使用 `group_name` 进行设备组筛选，系统不会将其解析为用户组。

---

## 地址簿授权

用户组直接接入现有的地址簿授权规则和共享地址簿接口：

| 方法 | 路径 | 用途与请求体格式 |
| :--- | :--- | :--- |
| `POST` | `/api/ab/rule` | 给用户组（`group`）、单个用户（`user`）或所有人授权 |
| `GET` | `/api/ab/rules?ab=<address-book-guid>&current=1&pageSize=100` | 分页查询授权规则（`{ "data": [...], "total": number }`） |
| `PATCH` | `/api/ab/rule` | 修改规则权限级别：`{ "guid": "rule-guid", "rule": 1\|2\|3 }` |
| `DELETE` | `/api/ab/rules` | 删除规则——请求体是纯 JSON 数组 `["rule-guid"]`（不是 `{ "ids": [...] }`） |
| `GET` | `/api/ab/shared/profiles` | 获取共享地址簿列表（按同样的权限规则计算） |
| `POST` | `/api/ab/shared/profiles` | 查询共享地址簿列表（按同样的权限规则计算） |

### 权限级别与判定规则

- **权限取值**：`rule` 可选 `1`（只读）、`2`（读写）或 `3`（完全控制）。
- **权限校验与互斥**：查询规则（`GET /api/ab/rules`）需要 `address_books.view` 权限；新增、修改或删除规则需同时具备 `address_books.share` 权限与该地址簿的完全控制权限。目标 `group` 必须存在，且 `user` 与 `group` 不可同时传入。
- **分页获取全部规则**：需管理全部规则的客户端须持续分页调用 `GET /api/ab/rules`，直至读取全部 `total` 条记录。
- **优先级与实时生效**：地址簿所有者始终拥有完全控制权限；其余用户在“直接授予本人的规则”“当前所在用户组的规则”“面向所有人的规则”中取最高权限。成员分组关系在每次读取时实时计算，因此调整用户所属组后权限立即生效，无需将规则复制到单个用户。

<details>
<summary>可直接复制的 <code>curl</code> 命令与响应示例（地址簿授权规则）</summary>

**查询地址簿授权规则（`GET /api/ab/rules`）**

```bash
curl -s "$BASE_URL/api/ab/rules?ab=<address-book-guid>&current=1&pageSize=100" \
  -H "Authorization: Bearer $TOKEN"
```

预期响应：

```json
{
  "data": [
    {
      "guid": "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d",
      "addressBook": {
        "guid": "<address-book-guid>",
        "name": "Production Fleet"
      },
      "user": null,
      "group": "f2d89530-94d8-4ca9-9122-62c136d9a384",
      "rule": 2,
      "ruleType": "group",
      "createdAt": "2026-07-15T12:00:00.000Z",
      "updatedAt": "2026-07-15T12:00:00.000Z",
      "target": {
        "name": "Operations"
      }
    }
  ],
  "total": 1
}
```

**新增用户组授权（`POST /api/ab/rule`）**

```bash
curl -s -X POST "$BASE_URL/api/ab/rule" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "guid": "<address-book-guid>",
    "group": "f2d89530-94d8-4ca9-9122-62c136d9a384",
    "rule": 2
  }'
```

预期响应：

```json
{
  "guid": "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d"
}
```

**修改授权级别（`PATCH /api/ab/rule`）**

```bash
curl -s -X PATCH "$BASE_URL/api/ab/rule" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "guid": "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d",
    "rule": 3
  }'
```

预期响应：

```json
{
  "message": "Updated successfully"
}
```

**删除授权规则（`DELETE /api/ab/rules`，请求体为纯 JSON 数组）**

```bash
curl -s -X DELETE "$BASE_URL/api/ab/rules" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '["3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d"]'
```

预期响应：

```json
{
  "message": "Deleted successfully"
}
```

</details>

---

## 升级时的自动处理

- **启动初始化**：服务启动时确保存在唯一的默认用户组，并为缺少有效分组的历史用户补齐默认用户组。
- **清理旧版地址簿目标**：旧版本中以空字符串表示的地址簿目标会转换为 SQL `NULL`。指向不存在用户组的规则将被移除——此类规则在旧版本中本就不生效，清理后可防止升级时意外变为“面向所有人”的授权。
- **数据库迁移**：表结构由 TypeORM 迁移管理（`synchronize: false`，详见 [数据库迁移说明](database-migrations.zh-CN.md)）。每次升级前请先备份数据库，再运行尚未执行的迁移。

---

## 前端页面配套功能

配套前端 `rustdesk-console-web` 扩展了现有的用户组、用户和共享地址簿页面：

- **用户组与成员**：支持查看成员列表、批量调整分组，并在页面上明确标出默认用户组、禁用其删除操作。
- **用户管理**：在创建和邀请表单里提供带校验的 `user_group_guid` 选择框，并在列表与详情里展示所属用户组；前端不会改名或重新解释遗留的 `group_name` 字段。
- **共享地址簿**：新增按用户组查看、添加、修改、删除授权的入口，只筛选针对用户组的规则（不改动直接用户规则和所有人规则），且仅对同时具备 `address_books.share` 与该地址簿完全控制权限的用户可见。
