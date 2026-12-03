# AgriBridge Farmer User Guide

Source identifier: `agribridge-farmer-user-guide`  
Edition: 1.1  
Language: English  
Source organization: AgriBridge project documentation

## Registration, verification, and profile

Register through the farmer account flow and complete the farmer profile. A
new or unreviewed farmer account remains pending until an administrator
reviews it. A verified farmer profile is required for supplier matching.
Use the farmer dashboard to review account and work summaries; use the
profile page to maintain farmgate details and the pickup coordinates used for
routing. Email is read-only on the profile page. Enter real farmgate
coordinates; a map view or browser location permission does not itself verify
a physical location.

## Product listings and inventory

Open Manage Produce or List New Crop Batch from the farmer portal. Add a
produce batch with its crop name, quantity, unit, price per unit, and
availability date. The form also supports variety, category, quality grade,
harvest date, and an optional produce image. If Other / Custom Crop is
selected, enter the actual crop name. Review the values and select Confirm
Listing to save.

The products page supports searching and category filtering. Use Edit to
change a batch and Hold or Release when those availability actions are
offered. A held or unavailable batch is not eligible for matching. Supplier
matching uses current available stock and each listing's minimum order
quantity; a batch can be excluded when it does not meet the buyer's request.
Listing a product does not reserve stock or create an order.

## Quality assessment and image assistance

The separate trained quality-assessment workflow accepts JPEG, PNG, or WebP
photos up to 10 MB for tomato, onion, potato, brinjal, capsicum, bitter gourd,
and pointed gourd. Choose or replace an image, select Analyze quality, review
the detections and advisory warning, and use Continue to Create Listing only
if the listing details are correct.

The assistant can also describe visible details in one JPEG, PNG, or WebP
image up to 5 MiB. This general Gemini image observation is not the trained
quality workflow and is not an official grade, food-safety assessment, weight
measurement, certification, or consignment verification. Submitted images
are sent to Gemini for processing and are not permanently stored by the
AgriBridge assistant. Predictions and visual descriptions can be wrong.

## Incoming orders and fulfilment

Open Track Orders or the farmer orders page to review order allocations for
your listings. An order may contain allocations from several farmers. Review
the quantity, status, fulfilment status, and available history. For eligible
allocations, use the displayed status action in sequence: Confirm, Start
Processing, then Ready for Pickup, as each becomes available.

After marking an allocation Ready for Pickup, coordinate with the
administrator. The farmer does not dispatch the consolidated buyer order.
Dispatch follows required physical verification and readiness checks for all
supplier allocations.

## Limits and support

The selected listing grade is farmer-provided information. Trained visual
detections and assistant image observations are advisory and do not certify
produce quality or safety. Route and delivery times are estimates, not live
traffic predictions or vehicle tracking. Contact the platform administrator
through the support channel provided to your organization if verification,
listing, or order information appears incorrect.
