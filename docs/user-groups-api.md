# User Groups API

**English** · [简体中文](user-groups-api.zh-CN.md)

[Home](../README.md) · [Operations Guide](guide.md)

API endpoints, membership rules, address-book permission priority, upgrade behavior, and frontend integration details for user groups.

> [!NOTE]
> User groups are separate from device groups. Each user belongs to **exactly one** user group, and the default group (which cannot be deleted) is assigned automatically whenever an admin or identity provider does not pick one. All `/api/user-groups` routes require an authenticated user holding the corresponding RBAC permission (`user_groups.view`, `user_groups.create`, `user_groups.edit`, `user_groups.delete`, or `user_groups.membership`; system owners have all permissions by default); NestJS controller decorators omit the global `/api` prefix, while all paths below include it.

---

## Authentication & Base URL

Export your Console URL and administrator JWT token once so every `curl` example below can be copied and run directly (all requests send `-H "Authorization: Bearer $TOKEN"`):

```bash
export BASE_URL="http://<server-ip>:21114"
export TOKEN="<ADMIN_JWT_TOKEN>"
```

---

## Managing User Groups

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/user-groups?current=1&pageSize=20&search=term` | List user groups (paginated, optional search) |
| `POST` | `/api/user-groups` | Create a user group |
| `PUT` | `/api/user-groups/:guid` | Update group name and/or note (all fields optional) |
| `DELETE` | `/api/user-groups/:guid` | Delete a non-default group (moves members and removes grants in one transaction) |

- **Naming rules**: Leading and trailing spaces are trimmed. Names must be unique regardless of case, while preserving the exact display casing you enter.
- **Default group**: The default group can be renamed or have its note edited, but cannot be deleted.
- **Single-transaction delete**: Deleting a non-default group moves all of its members into the default group and clears its address-book grants inside a single transaction.

<details>
<summary>Copy-paste <code>curl</code> &amp; response examples (CRUD)</summary>

**List user groups (`GET /api/user-groups`)**

```bash
curl -s "$BASE_URL/api/user-groups?current=1&pageSize=20&search=Operations" \
  -H "Authorization: Bearer $TOKEN"
```

Expected response:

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

**Create a user group (`POST /api/user-groups`)**

```bash
curl -s -X POST "$BASE_URL/api/user-groups" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Operations", "note": "Primary operators"}'
```

Expected response:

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

**Update a user group (`PUT /api/user-groups/:guid`, all fields optional)**

```bash
curl -s -X PUT "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"name": "Operations", "note": "Updated note"}'
```

Expected response:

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

**Delete a non-default user group (`DELETE /api/user-groups/:guid`)**

```bash
curl -s -X DELETE "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384" \
  -H "Authorization: Bearer $TOKEN"
```

Expected response:

```json
{
  "message": "User group deleted successfully",
  "moved_user_count": 4,
  "deleted_rule_count": 2
}
```

</details>

---

## Group Members

| Method | Path | Purpose |
| :--- | :--- | :--- |
| `GET` | `/api/user-groups/:guid/users?current=1&pageSize=20&search=term` | List members in a user group |
| `POST` | `/api/user-groups/:guid/users` | Move multiple users into this group at once |

- **All-or-nothing updates**: Every user GUID is validated before writing, and the bulk move commits together in a single transaction.
- **Removing users from a group**: Because every user must belong to a group, moving users into the default group is how you remove them from their current group.

<details>
<summary>Copy-paste <code>curl</code> &amp; response examples (Group Members)</summary>

**List members in a user group (`GET /api/user-groups/:guid/users`)**

```bash
curl -s "$BASE_URL/api/user-groups/f2d89530-94d8-4ca9-9122-62c136d9a384/users?current=1&pageSize=20" \
  -H "Authorization: Bearer $TOKEN"
```

Expected response:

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

**Bulk move users into a group (`POST /api/user-groups/:guid/users`)**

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

Expected response:

```json
{
  "message": "User group members updated",
  "moved_user_count": 2
}
```

</details>

---

## Assigning Users to a Group

- **Admin create & invite requests**: Accept an optional `user_group_guid` field (defaults to the default group if omitted):

  ```json
  { "user_group_guid": "f2d89530-94d8-4ca9-9122-62c136d9a384" }
  ```

- **User list & detail responses**: Include both `user_group_guid` and `user_group_name`:

  ```json
  {
    "user_group_guid": "f2d89530-94d8-4ca9-9122-62c136d9a384",
    "user_group_name": "Operations"
  }
  ```

- **Self-signup & automatic login flows**: Public registration, default-admin creation, LDAP JIT, and OIDC JIT always assign the default group internally.

> [!NOTE]
> **Deprecated `group_name` field**: Create and invite endpoints still accept the legacy `group_name` field, but it is deprecated and ignored. Console intentionally does not map it to a user group because existing APIs also use `group_name` for device-group filters.

---

## Address-Book Permissions

User groups integrate directly with the existing address-book rule and shared-profile endpoints:

| Method | Path | Purpose & Body Shape |
| :--- | :--- | :--- |
| `POST` | `/api/ab/rule` | Grant access to a user group (`group`), a user (`user`), or everyone |
| `GET` | `/api/ab/rules?ab=<address-book-guid>&current=1&pageSize=100` | List rules (`{ "data": [...], "total": number }`) |
| `PATCH` | `/api/ab/rule` | Update permission level: `{ "guid": "rule-guid", "rule": 1\|2\|3 }` |
| `DELETE` | `/api/ab/rules` | Delete rules — raw JSON GUID array `["rule-guid"]` (not `{ "ids": [...] }`) |
| `GET` | `/api/ab/shared/profiles` | List shared address-book profiles (same permission calculation) |
| `POST` | `/api/ab/shared/profiles` | Query shared address-book profiles (same permission calculation) |

### Permission Levels & Evaluation Rules

- **Permission levels**: `rule` accepts `1` (read-only), `2` (read/write), or `3` (full control).
- **Who can view and edit rules**: Listing rules (`GET /api/ab/rules`) requires the `address_books.view` RBAC permission, while creating, updating, or deleting rules requires `address_books.share` in addition to full control of the target address book. Any `group` target must exist, and `user` and `group` cannot be passed together.
- **Paging through all rules**: Clients that manage the full rule set must keep fetching pages from `GET /api/ab/rules` until all `total` rows have been read.
- **Priority & live lookup**: Owners always have full control. Other users get the highest level among rules matching them directly, their current user group, or everyone. Group membership is checked live on each read, so moving a user updates their access immediately without copying rules onto individual users.

<details>
<summary>Copy-paste <code>curl</code> &amp; response examples (Address-Book Rules)</summary>

**List rules for an address book (`GET /api/ab/rules`)**

```bash
curl -s "$BASE_URL/api/ab/rules?ab=<address-book-guid>&current=1&pageSize=100" \
  -H "Authorization: Bearer $TOKEN"
```

Expected response:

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

**Grant access to a user group (`POST /api/ab/rule`)**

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

Expected response:

```json
{
  "guid": "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d"
}
```

**Update permission level (`PATCH /api/ab/rule`)**

```bash
curl -s -X PATCH "$BASE_URL/api/ab/rule" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{
    "guid": "3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d",
    "rule": 3
  }'
```

Expected response:

```json
{
  "message": "Updated successfully"
}
```

**Delete rules (`DELETE /api/ab/rules`, raw JSON GUID array)**

```bash
curl -s -X DELETE "$BASE_URL/api/ab/rules" \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '["3a4b5c6d-7e8f-4a9b-8c0d-1e2f3a4b5c6d"]'
```

Expected response:

```json
{
  "message": "Deleted successfully"
}
```

</details>

---

## Upgrade Behavior

- **Startup setup**: Creates the single default group if needed and assigns it to any existing users missing a valid group.
- **Old address-book target cleanup**: Legacy empty-string targets are converted to SQL `NULL`. Rules pointing to unknown user groups are deleted because they never granted access in earlier releases and must not accidentally turn into everyone rules.
- **Database migrations**: The schema is managed by TypeORM migrations (`synchronize: false`; see [Database Migrations](database-migrations.md)). Always back up the database and run pending migrations before every upgrade.

---

## Frontend Integration

The companion `rustdesk-console-web` client extends the existing user group, user, and shared address-book pages:

- **User groups & members**: Member lists, bulk moves, and a clearly marked default group that cannot be deleted in the UI.
- **Users**: Validated `user_group_guid` pickers on create/invite forms and group labels on user views. The UI does not relabel or repurpose the legacy `group_name` field.
- **Shared address books**: List/add/update/delete controls for group grants filtered strictly to group rules (leaving direct-user and everyone rules untouched), shown only to users with `address_books.share` and full control of the address book.
