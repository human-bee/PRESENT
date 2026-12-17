# Room data in the native preview

Choose the record that owns the value first. Any number of views can subscribe to it. A different layout, a reload, or opening a second device does not require another persistent copy.

| Data | Authoritative record | Readers and writers |
| --- | --- | --- |
| Shared shapes, pages, widget state | Native tldraw room document and its sync stream | Room editor and server canvas tools under the existing room access rules |
| Shared feature request | One document metadata key per request ID | Boards hold membership, individual cards hold IDs and layout. The widget, DOM and selected-card agent tool use the same resolver in `shared/room-data.ts`. |
| Owner settings, thread holds and opted-in personal views | Server `RoomRecords` keyed by room, owner, kind and entity | Authorized server operations use version-checked writes. Thread identities include the host. |
| Accidental retry prevention | Expiring record in that same store | Only a digest of the message and a reservation flag. Expires at two minutes. Startup and periodic cleanup remove expired rows even if the widget stays closed. |
| Local edits awaiting sync | Browser recovery journal | Ordinary saved and open drafts become references after batched readback verifies the local document save. Failed writes retain recoverable edits. No network submissions replay on reload. |
| Private evidence, receipts and background work | Existing private attachment, delivery and job records | Use their existing permission-checked operations. Do not place credentials, private messages, screenshots or send permissions in the shared record. |

## Adding a widget or agent capability

Reuse the native document when everyone in the room can see the value. Give independently editable entities separate keys. Keep position, size and other presentation state on the view. Use a shared resolver for every presentation of an entity, including agent tools. Derive the DOM from the subscribed record. For private data, use an authorized server handler and the common room record interface. Set a lifetime for temporary reservations and enforce it on reads and writes. An unsaved edit or pending job can be the only copy and needs an acknowledgement before removal.

## Recovery and migration

On open, the server converts identical board entries in one native transaction. Different values for the same ID and unrecognized rows are preserved inline. This does not submit anything or change shape IDs. Refresh older clients when switching builds. The older client cannot render reference-only rows. A code-only downgrade would require expanding those references first.

Old private settings and views import on authorized access. The old file is removed only after matching readback. Unexpired retry records migrate with their remaining lifetime. The browser retains private draft material that cannot be reconstructed from a shared record, including attachments and pending destinations. Existing assets and operational histories are outside this migration.

## Storage providers

The Mini defaults to SQLite in the existing data directory. Only the server opens the file. Native room snapshots and assets retain their existing save paths. The optional server adapter uses `supabase/migrations/20261217221000_present_room_records.sql`, the existing server-side room library credentials and `PRESENT_ROOM_RECORDS=supabase`. Client roles have no direct table or RPC access. Enabling cloud library saves alone leaves private records local.

The hosted adapter covers private records. Switching drivers does not migrate a local SQLite file or establish multi-user identity. Before a hosted cutover, bind the current single-owner scope to authenticated account IDs, migrate and verify existing records, and configure cleanup while app servers are asleep. Run one authoritative provider at a time.
