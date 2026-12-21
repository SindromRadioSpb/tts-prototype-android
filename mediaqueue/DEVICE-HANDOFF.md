# Optional device handoff operation identifier

Deploy the additive migration before advertising or using this capability.
Authenticated POST /api/mentor-archive/device/status now advertises
`capabilities.handoff_operation_v1 = true`. Old clients ignore this field;
the old POST /api/mentor-archive/device/handoff remains supported.
Keyed clients use only authenticated POST /api/mentor-archive/device/handoff-v1,
which requires a valid operation identifier. An older server returns 404 there
rather than silently ignoring the key.

A client that deliberately initiates a handoff against a capable server freezes
the exact playlist ID, ordered distinct asset IDs, and course true/false.
It persists one identifier before the first attempt:
`h1_<13-digit Unix UTC milliseconds>_<32 lowercase hexadecimal random digits>`.
Within 24 hours, repeat only that exact request with the same device. The server
returns the same batch_id and url, plus `replayed:true`; for first acceptance,
`replayed:false`. It revalidates device and asset rights, rejects setting changes
for the same scoped ID (MENTOR_HANDOFF_CONFLICT, 409), and never silently creates
a new draft for an expired/deleted/changed one (MENTOR_HANDOFF_EXPIRED, 409).
The five-minute future clock tolerance and date-bearing operation ID bound
server receipt retention. A single guarded SQLite view INSERT atomically creates
the draft and receipt, without an explicit rollback on the shared connection. No absolute device/server paths are retained.

The caller must not treat an omitted capability or omitted replay field as
confirmation that this protocol ran. After an ambiguous response without an
affirmative capability, inspect server plans; do not retry against a downgraded
server or generate a new ID automatically. Draft acceptance does not create
assignments, publish, modify an existing ASR asset, or bypass owner confirmation.
The migration down step drops only the new receipt table; old drafts remain.
When rolling back, gate upgraded clients against retries before dropping server
capability and use the existing read-only status/owner workflow for uncertainty.
