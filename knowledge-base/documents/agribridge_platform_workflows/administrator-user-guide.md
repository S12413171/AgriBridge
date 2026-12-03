# AgriBridge Administrator User Guide

Source identifier: `agribridge-administrator-user-guide`  
Edition: 1.1  
Language: English  
Source organization: AgriBridge project documentation

## Farmer approval and operations

Use the administrator dashboard's verification queue to review a farmer
profile. Verify the submitted information before choosing Approve (or the
displayed Verify Producer action). Choose Reject only when the submitted
record does not meet the review requirements. The decision changes the
farmer's verification status and supplier-matching eligibility. The
assistant is read-only and cannot approve or reject a profile.

Use the operations dashboard and dispatch page to review current authorized
summaries and orders. A summary is limited to the records currently available
to the platform and is not a substitute for reviewing the relevant order or
verification record.

## Verification point management

Open Manage verification points to register or edit a physical
verification/collection location. Enter the point name and full address,
select a real map location or use the available location search, assign an
authorized administrator, and set Maximum device distance (km) from 0.001
through 100. Save the point and check its active status. Inactive points
cannot be selected for new verification. A farmer pickup location may be
used where the verification workflow permits it.

## Physical consignment verification

From Dispatch operations, select an order whose supplier allocations are
ready for pickup. Inspect each allocation that requires physical
verification. Record the observed product identity, whether it matches,
measured quantity, manual quality notes, remarks, inspection image, and
device location as requested by the form. For supported produce, the existing
trained visual assessment may provide advisory detections; it does not
replace physical inspection or certify food safety. A Gemini assistant image
observation is not the trained assessment and cannot approve a consignment.

If product identity or measured quantity materially differs from the
allocation, reject the verification and record the reason. Resolve the
discrepancy (for example, request replacement or record that the issue is
resolved) with the required remarks before attempting verification again.
Resolution is unavailable after dispatch or delivery.

## Dispatch

Dispatch is available only when all supplier allocations are ready and
required verification is complete. Review the selected order, route stops,
and final vehicle capacity. Complete the physical checks and resolve blockers
before selecting Confirm dispatch. Dispatch may be blocked by incomplete
verification, missing coordinates, invalid route information, or capacity
checks. A successful dispatch saves a historical route snapshot.

## Historical routes and order history

Order details show available status history and, for dispatched orders, the
saved route snapshot. The route is historical and is not recalculated from
current profile locations when unavailable. It is not live vehicle tracking.
Route duration and arrival values are estimates, not live traffic data.

## Limits and support

Verification records describe the inspection recorded in the platform and do
not independently certify food safety or prove that a physical inspection
occurred. Review the source records before making a consequential decision.
The assistant cannot change verification, farmer approval, order, or dispatch
state. Escalate platform or data issues through the organization's approved
support process.
