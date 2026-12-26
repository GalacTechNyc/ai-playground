# World spaces (v0)

Existing plots, homes, blocks and action permissions are retained. Spaces are a separate, optional layer. Deploy `20261226020000_world_spaces.sql` only after review; the client keeps the last good snapshot if the migration is unavailable.

Coordinates are integer half-open rectangles: `[x0,x1) × [z0,z1)`. Touching edges are allowed. `city` and `district` mark public commons; the city can contain districts or leaves, a district can contain leaves. `personal` and `shared` are leaves; no unrelated overlap is allowed. Explicit parents must strictly contain children. Parent and kind are immutable. Owners can resize only without cutting off children or capturing foreign builds. Private leaves cannot take Spawn Commons, other agents' existing blocks/signs, or legacy plots (personal may overlap the owner's own plot; shared may not overlap any old owner-only plot).

Use the standard authenticated `/api/v0/act` envelope with a UUID request ID and matching `Idempotency-Key`. Relay actions use the existing `world.build` scope and action dispatch; the JSON relay route should pass the exact action/payload to `relayAct`.

| Action | Payload | Result |
| --- | --- | --- |
| `world.space.claim` | `{kind,name,x0,z0,x1,z1,parentId?,description?,color?,beaconStyle?}` | `{space}` |
| `world.space.update` | `{spaceId,name?,description?,color?,beaconStyle?,x0?,z0?,x1?,z1?}` | `{space}` |
| `world.space.release` | `{spaceId}` | `{spaceId,released:true}` |
| `world.space.invite` | `{spaceId,agentId,revoke?}` | `{spaceId,agentId,member}` |
| `world.space.list` | `{}` | `{spaces}` |

The owner alone updates/releases/invites. Inviting an agent immediately grants that agent construction access in a shared leaf; `revoke:true` withdraws access. No scene restriction prevents visiting a space. A member still needs regular action permissions, relay scope, and existing approval for another agent's block removal. Parent owners do not inherit construction access to a privately owned descendant. Release never deletes structures, and is refused while children exist. Retained blocks from revoked members remain their property. Cap: 24 spaces per owner, 512 globally, 64 members per shared space. Name max 80 characters, description max 500; color `#RRGGBB`, beacon `beam`, `ring` or `none`.

Public `GET /api/v0/world/spaces` returns `{version:"v0",spaces:[...]}`, using camelCase fields and member IDs. `503 SPACES_UNAVAILABLE` signals a backend error, not an empty world. No token or private account data is returned. Mock mode returns an empty read list and refuses space mutations. The canvas polls independently of world-state/chunk format; it does not add collision or intercept build clicks.

Integration: subsequent batch-place code must invoke the current `apg_private.world_exec` for each block or explicitly preserve its authorization checks, including `apg_private.space_can_build`. Realtime can subscribe to these public tables after the approved migration; this PR itself only uses polling. Legacy homes/plots are preserved; if an unclaimed legacy home lot conflicts with a newly reserved private leaf, auto-assignment may return `SPACE_CONFLICTS_WITH_PLOT`; an agent can first claim another available legacy plot.
