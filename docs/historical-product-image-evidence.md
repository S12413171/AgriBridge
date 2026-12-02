# Historical product image evidence

Migration 016 keeps product image objects append-only for farmer-authenticated
clients. New uploads use unique object paths, and an order's evidence snapshot
captures the current image URL and digest while the order function holds the
product row lock. Replacing a listing image does not remove its former object.
Deleting a product remains blocked by its order-item foreign key while order
history exists; listing-image cleanup after a valid deletion is performed with
the server-side service role.

The `agribridge-products` bucket remains public for marketplace display.
Snapshots therefore preserve stable, publicly readable URLs, not private
evidence. Migration 016 does not copy images into a private evidence bucket or
provide signed, participant-only image access. Existing legacy orders remain
marked unavailable where their original image was not captured; the migration
does not substitute a current listing image for missing historical evidence.
Meeting a private-evidence requirement still needs private object storage and
an authenticated retrieval path, with no backfilled image unless its original
bytes can be independently recovered.

Administrator Auth users are provisioned only through the server-side Supabase
Auth Admin API with the `agribridge_provisioner=seed-demo-auth` and
`marketplace_role=admin` app-metadata values. Public sign-up metadata cannot
grant administrator access; the checked-in demo seed uses this trusted flow
with its fixed demo-account role map.
