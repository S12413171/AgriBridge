export const assistantPageIds = [
  'farmer_dashboard',
  'farmer_products',
  'farmer_quality',
  'farmer_orders',
  'farmer_profile',
  'buyer_dashboard',
  'buyer_matching',
  'buyer_orders',
  'buyer_order_detail',
  'buyer_route',
  'buyer_profile',
  'admin_dashboard',
  'admin_dispatch',
  'admin_order_detail',
  'admin_verification_points',
] as const

export type AssistantPageId = typeof assistantPageIds[number]
export type AssistantPageRole = 'farmer' | 'buyer' | 'admin'
export type AssistantLanguage = 'en' | 'hi' | 'mr'

export interface AssistantPageDefinition {
  id: AssistantPageId
  role: AssistantPageRole
  route: string
  purpose: string
  visibleButtons: readonly string[]
  formFields: readonly string[]
  prerequisites: readonly string[]
  actions: readonly string[]
  commonMistakes: readonly string[]
  workflow: readonly string[]
  limitations: readonly string[]
  guideSection: string
  suggestions: Partial<Record<AssistantLanguage, readonly string[]>>
}

export interface AssistantPageReference {
  id: AssistantPageId
  route: string
}

export const assistantPageRegistry = [
  {
    id: 'farmer_dashboard',
    role: 'farmer',
    route: '/farmer/dashboard',
    purpose: 'Review the signed-in farmer portal overview, own listing and order summaries, and navigation to common farmer tasks.',
    visibleButtons: ['List New Crop Batch', 'View Lot Allocations', 'Manage Lot', 'Track Orders', 'Manage Produce', 'Producer Profile', 'Refresh'],
    formFields: [],
    prerequisites: ['Sign in with a farmer account.'],
    actions: ['Open crop inventory, incoming lot allocations, or the farmer profile using the dashboard links.', 'Use Refresh to request the latest dashboard data.'],
    commonMistakes: ['A dashboard summary is not a payout statement; open the relevant order or profile workflow for details.'],
    workflow: ['Review the own-account overview.', 'Use Manage Produce or List New Crop Batch to maintain listings.', 'Use Track Orders or View Lot Allocations to continue fulfilment.'],
    limitations: ['Only account-authorized data is displayed.', 'Summary values reflect currently available platform records.'],
    guideSection: 'Farmer User Guide: Farmer dashboard',
    suggestions: {
      en: ['How do I list a crop batch from this page?', 'Where can I see my incoming lot allocations?'],
      hi: ['इस पेज से फसल बैच कैसे सूचीबद्ध करूँ?', 'अपने आने वाले लॉट आवंटन कहाँ देखूँ?'],
    },
  },
  {
    id: 'farmer_products',
    role: 'farmer',
    route: '/farmer/products',
    purpose: 'Create, find, edit, hold, release, and maintain the farmer’s own produce batch listings and inventory.',
    visibleButtons: ['Add Produce Batch', 'Edit', 'Hold', 'Release', 'Cancel', 'Confirm Listing', 'Choose image', 'Analyze quality', 'Analyze again', 'Continue to Create Listing'],
    formFields: ['Crop name (required)', 'Actual crop name (when Other / Custom Crop is selected)', 'Variety', 'Category', 'Quality Grade', 'Quantity', 'Unit', 'Price per unit', 'Harvest Date', 'Available from (required)', 'Optional produce image (up to 4 MiB / 4,194,304 bytes) and advisory quality assessment'],
    prerequisites: ['Sign in with the owning farmer account.', 'Enter a positive quantity and price; choose an availability date before confirming a listing.'],
    actions: ['Search batches and filter by category.', 'Add Produce Batch, complete the form, review it, and select Confirm Listing.', 'Use Edit to change a batch; use Hold or Release to change availability when offered.'],
    commonMistakes: ['Choose the actual crop when using Other / Custom Crop.', 'Do not treat an optional image assessment as a certified grade or safety decision.', 'A batch can be absent from matching when its available quantity does not meet the buyer’s minimum order quantity.'],
    workflow: ['Open Add Produce Batch.', 'Enter crop, quantity, unit, unit price, and availability date; complete optional details as needed.', 'Review any advisory image assessment and the listing values.', 'Confirm Listing, then use search, category filters, Edit, Hold, or Release to manage the batch.'],
    limitations: ['The form’s selected grade is farmer-provided listing information.', 'The separate trained quality workflow accepts JPEG, PNG, or WebP up to 4 MiB (4,194,304 bytes) and remains advisory.', 'Changes affect the farmer’s listing; they do not create or confirm an order.'],
    guideSection: 'Farmer User Guide: Product listings and inventory',
    suggestions: {
      en: ['Which fields are required to add a produce batch?', 'How do I hold or release a listing?'],
      hi: ['फसल बैच जोड़ने के लिए कौन-से फ़ील्ड आवश्यक हैं?', 'लिस्टिंग को होल्ड या जारी कैसे करें?'],
    },
  },
  {
    id: 'farmer_quality',
    role: 'farmer',
    route: '/farmer/quality',
    purpose: 'Run the existing trained YOLO visual quality-assessment workflow on a supported produce photograph before creating a listing.',
    visibleButtons: ['Choose image', 'Replace', 'Remove', 'Analyze quality', 'Analyze again', 'Continue to Create Listing'],
    formFields: ['One supported JPEG, PNG, or WebP produce image (up to 4 MiB / 4,194,304 bytes).'],
    prerequisites: ['Select a clear image of potato, bitter gourd, brinjal, capsicum, onion, pointed gourd, or tomato.', 'The quality service must be available to return a result.'],
    actions: ['Choose or replace an image, select Analyze quality, review detections, and optionally continue to the listing form.'],
    commonMistakes: ['This is the separate trained YOLO workflow, not the assistant’s general Gemini image observation.', 'Object counts and visible condition do not establish weight, food safety, certification, or the condition of an entire consignment.'],
    workflow: ['Choose image.', 'Select Analyze quality and review the returned detections and advisory warning.', 'If appropriate, select Continue to Create Listing and verify all listing fields.'],
    limitations: ['Only the listed vegetables are supported by this workflow.', 'Predictions may be incorrect and do not assign an official quality grade or food-safety certification.'],
    guideSection: 'Farmer User Guide: Quality assessment',
    suggestions: {
      en: ['How do I run the trained quality assessment?', 'What can the quality result not certify?'],
      hi: ['प्रशिक्षित गुणवत्ता आकलन कैसे चलाऊँ?', 'गुणवत्ता परिणाम किन बातों को प्रमाणित नहीं करता?'],
    },
  },
  {
    id: 'farmer_orders',
    role: 'farmer',
    route: '/farmer/orders',
    purpose: 'Review the signed-in farmer’s order allocations, lifecycle states, and currently available fulfilment actions.',
    visibleButtons: ['Refresh', 'All', 'Confirm', 'Start Processing', 'Ready for Pickup'],
    formFields: [],
    prerequisites: ['Sign in with the farmer account that owns the supplier allocation.'],
    actions: ['Filter allocations by status.', 'For eligible rows, use Confirm, then Start Processing, then Ready for Pickup as each action becomes available.'],
    commonMistakes: ['A farmer marks their own allocation ready; an authorized administrator coordinates consolidated dispatch.', 'Do not expect a farmer control to dispatch the buyer’s consolidated order.'],
    workflow: ['Refresh or filter the allocation list.', 'Open the relevant order row and review its status and quantity.', 'Use only the action currently offered for that status.', 'Coordinate with the administrator after marking the allocation Ready for Pickup.'],
    limitations: ['Only permitted status transitions are available.', 'The page does not itself record physical consignment verification or final dispatch.'],
    guideSection: 'Farmer User Guide: Incoming orders and order fulfilment',
    suggestions: {
      en: ['Why is my order not ready for pickup?', 'What happens after I select Ready for Pickup?'],
      hi: ['मेरा ऑर्डर पिकअप के लिए तैयार क्यों नहीं है?', 'Ready for Pickup चुनने के बाद क्या होगा?'],
    },
  },
  {
    id: 'farmer_profile',
    role: 'farmer',
    route: '/farmer/profile',
    purpose: 'Update the farmer profile and the real farmgate pickup location used for routing.',
    visibleButtons: ['Use current location', 'Save Changes'],
    formFields: ['Full Name', 'Email (read-only)', 'Farmer Type', 'FPO Name (for FPO)', 'Address', 'District', 'State', 'Pincode', 'Latitude', 'Longitude'],
    prerequisites: ['Use the farmer account whose profile and pickup location should be updated.', 'Enter real farmgate details; a valid latitude/longitude pair is needed for routing.'],
    actions: ['Update the profile and pickup address.', 'Use current location or enter coordinates, review them, and select Save Changes.'],
    commonMistakes: ['Browser location permission may be denied; enter verified coordinates or retry.', 'Do not save a sample or guessed farm location; routing is unavailable until valid coordinates are saved.'],
    workflow: ['Review Basic Information and Farmer Type.', 'Complete the Farmgate Dispatch Point fields.', 'Set actual coordinates with Use current location or manual entry.', 'Select Save Changes and resolve any validation error.'],
    limitations: ['Email is read-only on this page.', 'FPO Name is shown only when Farmer Type is FPO.', 'Coordinates support routing and do not prove physical attendance.'],
    guideSection: 'Farmer User Guide: Registration, profile, and verification',
    suggestions: {
      en: ['How do I set my farm pickup location?', 'Why is routing unavailable for my profile?'],
      hi: ['अपने खेत का पिकअप स्थान कैसे सेट करूँ?', 'मेरी प्रोफ़ाइल के लिए रूटिंग उपलब्ध क्यों नहीं है?'],
    },
  },
  {
    id: 'buyer_dashboard',
    role: 'buyer',
    route: '/buyer/dashboard',
    purpose: 'Review the buyer procurement overview, own order summaries, dashboard tabs, and links to matching and routes.',
    visibleButtons: ['Browse Marketplace', 'Find Suppliers', 'View Orders', 'Optimize Route', 'Procurement Overview', 'Demand Forecasting', 'Logistics Routing', 'Refresh'],
    formFields: [],
    prerequisites: ['Sign in with the buyer account whose procurement information should be shown.'],
    actions: ['Choose Procurement Overview, Demand Forecasting, or Logistics Routing.', 'Use Find Suppliers to open matching, View Orders for order tracking, or Optimize Route for route information.'],
    commonMistakes: ['Forecasts are estimates, not confirmed orders or guaranteed demand.', 'A dashboard summary does not replace the order details page.'],
    workflow: ['Review the current overview.', 'Open Find Suppliers to create a procurement request.', 'Use View Orders to inspect created orders and their current status.'],
    limitations: ['Live database information is limited to the authorized buyer account.', 'Forecast and route outputs are estimates, not guarantees.'],
    guideSection: 'Buyer User Guide: Marketplace and supplier matching',
    suggestions: {
      en: ['Where do I start a supplier search?', 'Where can I check my latest order?'],
      hi: ['आपूर्तिकर्ता खोज कहाँ से शुरू करूँ?', 'अपना नवीनतम ऑर्डर कहाँ देखूँ?'],
    },
  },
  {
    id: 'buyer_matching',
    role: 'buyer',
    route: '/buyer/matching',
    purpose: 'Match buyer procurement criteria to available supplier listings and create a consolidated multi-supplier order.',
    visibleButtons: ['Reset Criteria', 'Modify Parameters', 'Find Optimal Suppliers', 'Apply Parameters & Evaluate', 'Proceed to Consolidated Order', 'Place Order with Recommended Combination', 'View Orders', 'View Route', 'Search', 'Detect My Location', 'Suggest address from this point', 'Change Location', 'Clear Location'],
    formFields: ['Product', 'Required Volume', 'Quality Preference', 'Max Unit Price (optional)', 'Max Proximity Radius (km, optional and requires coordinates)', 'Buyer latitude and longitude (map, GPS, or manual entry)', 'Selected map location and optional address'],
    prerequisites: ['Choose a product and enter a positive whole quantity.', 'A distance radius requires valid buyer coordinates.', 'Matching uses current available listings and minimum order quantities.'],
    actions: ['Review or Modify Parameters.', 'Choose product, quantity, quality preference, optional price and distance filters.', 'Select a procurement location if distance filtering is needed.', 'Select Apply Parameters & Evaluate to run matching, review eligible allocations, then use Proceed to Consolidated Order or the recommended-combination action when shown.'],
    commonMistakes: ['An address search result is a suggestion; review it and verify the selected point.', 'No coordinates means distance is not evaluated; a radius without coordinates cannot be used.', 'A listing below its minimum order quantity is excluded.', 'Matching does not reserve stock until order creation succeeds.'],
    workflow: ['Select Modify Parameters.', 'Set the required product and volume, then optional quality, price, radius, and location.', 'Select Apply Changes and inspect supplier allocations.', 'Review the proposed consolidated order before placing it.', 'Use View Orders or View Route after successful creation.'],
    limitations: ['Supplier results depend on current stock and saved or selected coordinates.', 'Distance may be straight-line and is not live traffic.', 'The page does not guarantee future stock or supplier acceptance.'],
    guideSection: 'Buyer User Guide: Supplier matching, procurement location, and multi-supplier ordering',
    suggestions: {
      en: ['How do I choose a procurement location?', 'Why were some suppliers excluded from my results?'],
      hi: ['खरीद का स्थान कैसे चुनूँ?', 'मेरे परिणामों से कुछ आपूर्तिकर्ता क्यों हटाए गए?'],
    },
  },
  {
    id: 'buyer_orders',
    role: 'buyer',
    route: '/buyer/orders',
    purpose: 'Search, sort, filter, and open the signed-in buyer’s procurement orders.',
    visibleButtons: ['Refresh Orders', 'New Requisition', 'Clear Filters', 'View Record'],
    formFields: ['Search by Order ID, commodity, or producer', 'Status filter', 'Sort order (newest, oldest, highest value, or highest volume)'],
    prerequisites: ['Sign in with the buyer account that created the orders.'],
    actions: ['Use search, status filters, and sorting to find an order.', 'Select View Record for details or New Requisition to open supplier matching.'],
    commonMistakes: ['Clear Filters resets the status filter and search text.', 'An estimated arrival is not proof of receipt; confirm receipt only after physical arrival on the order details page.'],
    workflow: ['Find the order with search or filters.', 'Select View Record.', 'Review allocations, status and dispatch details; use the receipt action only after the goods arrive.'],
    limitations: ['Only the signed-in buyer’s authorized orders are available.', 'Search and filters do not change order state.'],
    guideSection: 'Buyer User Guide: Order tracking and receipt confirmation',
    suggestions: {
      en: ['How can I find an order by commodity?', 'Where do I confirm receipt?'],
      hi: ['फसल के नाम से ऑर्डर कैसे खोजूँ?', 'प्राप्ति की पुष्टि कहाँ करूँ?'],
    },
  },
  {
    id: 'buyer_order_detail',
    role: 'buyer',
    route: '/buyer/orders/[id]',
    purpose: 'Review one authorized buyer order, its supplier allocations, lifecycle, estimated delivery, and receipt action.',
    visibleButtons: ['Back to Orders', 'View Route', 'View Order Manifest', 'Print Order', 'Save JSON', 'Copy JSON', 'Confirm receipt'],
    formFields: [],
    prerequisites: ['Open an order belonging to the signed-in buyer.', 'Receipt confirmation is appropriate only after the produce has physically arrived.'],
    actions: ['Review status, supplier allocations, lifecycle history and delivery information.', 'Use View Route for route details, View Order Manifest for the record, or Confirm receipt after delivery.'],
    commonMistakes: ['Do not treat an estimated arrival as a confirmed delivery.', 'The manifest contains order information; do not share it publicly.'],
    workflow: ['Open View Record from Buyer Orders.', 'Review the status and allocation details.', 'Use View Route for the saved route estimate.', 'Confirm receipt only after physical arrival and inspection.'],
    limitations: ['Route and arrival values are planning estimates, not live vehicle tracking.', 'Receipt confirmation records buyer-reported arrival; it is not a produce quality certification.'],
    guideSection: 'Buyer User Guide: Order tracking, estimated delivery, and receipt confirmation',
    suggestions: {
      en: ['What does this order status mean?', 'When should I select Confirm receipt?'],
      hi: ['इस ऑर्डर की स्थिति का क्या अर्थ है?', 'Confirm receipt कब चुनना चाहिए?'],
    },
  },
  {
    id: 'buyer_route',
    role: 'buyer',
    route: '/buyer/route',
    purpose: 'View route-planning information for an accessible buyer order or its saved historical dispatch route.',
    visibleButtons: ['Refresh', 'Copy route summary', 'Print dispatch manifest'],
    formFields: [],
    prerequisites: ['Open an accessible order route, usually from View Route on the order details page.', 'The buyer profile must have valid delivery coordinates for route planning.'],
    actions: ['Review supplier pickups, route stops, estimated distance, and duration.', 'Refresh to load the latest permitted route information.'],
    commonMistakes: ['A planning route is not live GPS tracking.', 'A historical route is a saved snapshot; it is not recalculated from current profile locations.'],
    workflow: ['Open View Route from an order.', 'Review the stops and the estimate methodology.', 'Use Refresh if needed; use Copy route summary or Print dispatch manifest for the displayed information.'],
    limitations: ['Route geometry and duration are estimates, not live traffic or vehicle tracking.', 'The buyer cannot dispatch from this page.', 'A historical route may be unavailable if no snapshot was saved.'],
    guideSection: 'Buyer User Guide: Order tracking and estimated delivery',
    suggestions: {
      en: ['How is the delivery estimate calculated?', 'Where can I see the saved dispatch route?'],
      hi: ['डिलीवरी का अनुमान कैसे निकाला जाता है?', 'सहेजा गया डिस्पैच रूट कहाँ देखूँ?'],
    },
  },
  {
    id: 'buyer_profile',
    role: 'buyer',
    route: '/buyer/profile',
    purpose: 'Update the buyer’s procurement profile and delivery location used by distance matching and route planning.',
    visibleButtons: ['Use current location', 'Save Changes'],
    formFields: ['Full Name', 'Buyer Type', 'Business Name (for retailer, wholesaler, or institution)', 'District', 'State', 'Address', 'Pincode', 'Latitude', 'Longitude', 'Email and Account Type (read-only account information)'],
    prerequisites: ['Sign in with the buyer account to be updated.', 'Provide real delivery coordinates before using distance-based matching or routing.'],
    actions: ['Update buyer profile details and delivery address.', 'Use current location or enter coordinates, then select Save Changes.'],
    commonMistakes: ['Location detection can fail when browser permission is denied.', 'A distance radius cannot be applied without valid coordinates.', 'Do not use a sample location.'],
    workflow: ['Complete Basic Information.', 'Enter the actual delivery address.', 'Set latitude and longitude, using Use current location if desired.', 'Select Save Changes and resolve any validation error.'],
    limitations: ['Email and account type are displayed as account information, not editable profile fields.', 'The selected location is used for matching/routing and does not confirm delivery.'],
    guideSection: 'Buyer User Guide: Procurement location',
    suggestions: {
      en: ['How do I set my delivery location?', 'Why is the distance filter unavailable?'],
      hi: ['अपना डिलीवरी स्थान कैसे सेट करूँ?', 'दूरी फ़िल्टर उपलब्ध क्यों नहीं है?'],
    },
  },
  {
    id: 'admin_dashboard',
    role: 'admin',
    route: '/admin/dashboard',
    purpose: 'Review operations summaries, farmer verification queues, and order information, and navigate to dispatch operations.',
    visibleButtons: ['Operations Overview', 'Procurement Orders', 'Users & Buyers', 'Producers & FPOs', 'Producer / Buyer Registry', 'Verification Queue', 'Audit & Activity Log', 'Dispatch operations', 'Verify Producer', 'Reject Application', 'Approve', 'Reject'],
    formFields: ['Order search (Order ID, commodity, or producer)', 'Order status filter', 'Farmer verification decision and any displayed confirmation/remarks fields'],
    prerequisites: ['Sign in with an administrator account.', 'Farmer verification decisions require reviewing the submitted profile information.'],
    actions: ['Use the dashboard tabs to review operational sections.', 'Review a pending farmer and choose Verify Producer/Approve or Reject Application/Reject only when the evidence supports the decision.', 'Open Dispatch operations for readiness and route work.'],
    commonMistakes: ['Do not approve based only on an uploaded assistant image or model-generated text.', 'A dashboard count is only as current as its underlying platform data.', 'Approval and rejection are consequential administrator actions; the assistant never performs them.'],
    workflow: ['Open the relevant dashboard tab.', 'Review the actual farmer or order record and status.', 'For a pending farmer, verify the record before choosing the displayed action.', 'Use Dispatch operations for dispatch readiness and physical consignment checks.'],
    limitations: ['Only authorized administrator summaries and records should be used.', 'This assistant is read-only; it cannot approve farmers or modify orders.'],
    guideSection: 'Administrator User Guide: Farmer approval and operational overview',
    suggestions: {
      en: ['What should I review before verifying a farmer?', 'How do I continue from the verification queue to dispatch?'],
      hi: ['किसान को सत्यापित करने से पहले क्या जाँचूँ?', 'सत्यापन कतार से डिस्पैच तक कैसे जाएँ?'],
    },
  },
  {
    id: 'admin_dispatch',
    role: 'admin',
    route: '/admin/dispatch',
    purpose: 'Select an order whose supplier allocations are ready, review its route, perform required physical verification, and confirm authorized dispatch.',
    visibleButtons: ['Manage verification points', 'Back to admin dashboard', 'Refresh', 'Confirm dispatch', 'Copy route summary', 'Print dispatch manifest', 'Detect My Location', 'Search'],
    formFields: ['Select ready order', 'Final vehicle capacity (kg), required for dispatch', 'Physical verification point/location', 'Per allocation: observed produce identity, identity match, measured quantity, manual quality notes, remarks, inspection image, and device GPS'],
    prerequisites: ['All supplier allocations must be Ready for Pickup.', 'Required physical verification must be approved.', 'A valid route and in-capacity vehicle must be available.', 'The administrator must use a real verification location and record actual inspection evidence.'],
    actions: ['Select a ready order.', 'Review route stops and capacity; enter final vehicle capacity.', 'Complete physical verification for every allocation that requires it.', 'Select Confirm dispatch only when the interface reports all readiness conditions complete.'],
    commonMistakes: ['A screenshot or Gemini image interpretation is not physical verification.', 'Do not approve identity or quantity discrepancies; reject and resolve them.', 'Dispatch is blocked by incomplete verification, missing coordinates, invalid route snapshots, or exceeded capacity.'],
    workflow: ['Select the ready order.', 'Review route and supplier allocations.', 'Capture fresh inspection evidence, record device GPS, observed identity, measured amount, manual quality notes and remarks.', 'Run the existing YOLO assessment for supported produce as required, alongside manual inspection.', 'Resolve all blockers, confirm vehicle capacity, and dispatch.'],
    limitations: ['YOLO results are advisory; the administrator makes the physical verification decision.', 'Route and travel duration are estimates, not live traffic or vehicle tracking.', 'The assistant has no write-capable verification or dispatch action.'],
    guideSection: 'Administrator User Guide: Physical consignment verification and dispatch',
    suggestions: {
      en: ['Why is Confirm dispatch unavailable?', 'What evidence is required for physical verification?'],
      hi: ['Confirm dispatch उपलब्ध क्यों नहीं है?', 'भौतिक सत्यापन के लिए कौन-सा साक्ष्य चाहिए?'],
    },
  },
  {
    id: 'admin_order_detail',
    role: 'admin',
    route: '/admin/orders/[id]',
    purpose: 'Read an authorized order’s status, supplier allocations, lifecycle history, and saved historical dispatch route.',
    visibleButtons: ['Back to admin dashboard', 'Dispatch operations', 'Verification points'],
    formFields: [],
    prerequisites: ['Open an order visible to the administrator.'],
    actions: ['Review status, allocations and history.', 'For shipped or delivered orders, inspect the saved route snapshot when available.'],
    commonMistakes: ['A missing historical route is reported as unavailable; the page does not reconstruct one from current profile locations.', 'Do not infer a live location from the saved route.'],
    workflow: ['Open the order details from the administrator dashboard.', 'Review status and supplier allocation rows.', 'Use Dispatch operations for a ready order or Verification points to manage locations.'],
    limitations: ['The detail page is read-only for route history.', 'Saved route information is historical and not live tracking.'],
    guideSection: 'Administrator User Guide: Historical routes and order history',
    suggestions: {
      en: ['Where can I review a saved dispatch route?', 'What should I do if the historical route is unavailable?'],
      hi: ['सहेजा गया डिस्पैच रूट कहाँ देखूँ?', 'ऐतिहासिक रूट उपलब्ध न हो तो क्या करें?'],
    },
  },
  {
    id: 'admin_verification_points',
    role: 'admin',
    route: '/admin/verification-points',
    purpose: 'Register, edit, activate, or deactivate real physical inspection/collection locations and assign an authorized verifier.',
    visibleButtons: ['Back to dispatch', 'Register verification point', 'Save verification point', 'Cancel edit', 'Edit', 'Deactivate', 'Activate', 'Search', 'Detect My Location', 'Suggest address from this point', 'Clear Location'],
    formFields: ['Point name', 'Full address', 'Map-selected real location', 'Authorized administrator', 'Maximum device distance (km)'],
    prerequisites: ['Sign in with an administrator account.', 'Select a real map location and assign an authorized administrator before saving.', 'Maximum device distance must be between 0.001 and 100 km.'],
    actions: ['Register a new point or select Edit on an existing one.', 'Search an address or select a real point on the map; review suggested address text.', 'Assign a verifier, set device distance, and save.', 'Use Activate or Deactivate to change availability for new verification.'],
    commonMistakes: ['The map’s initial view is not a saved location.', 'Address suggestions must be reviewed and corrected before saving.', 'Inactive points cannot be selected for new verification.'],
    workflow: ['Select Register verification point or Edit.', 'Enter point name and full address.', 'Select a real point on the map; optionally search or detect device location.', 'Choose an Authorized administrator and set Maximum device distance (km).', 'Save the point and verify its active status.'],
    limitations: ['A farmer pickup location can be used where the verification workflow permits it.', 'Managing a point does not itself approve a consignment.'],
    guideSection: 'Administrator User Guide: Verification point management',
    suggestions: {
      en: ['How do I choose a real verification location?', 'Why can’t I select an inactive verification point?'],
      hi: ['वास्तविक सत्यापन स्थान कैसे चुनूँ?', 'निष्क्रिय सत्यापन बिंदु क्यों नहीं चुन सकता?'],
    },
  },
] as const satisfies readonly AssistantPageDefinition[]

export type AssistantPage = typeof assistantPageRegistry[number]

export function getAssistantPageContext(
  reference: AssistantPageReference,
  role: AssistantPageRole,
): AssistantPage | null {
  return assistantPageRegistry.find((page) =>
    page.id === reference.id && page.route === reference.route && page.role === role,
  ) ?? null
}

export function resolveAssistantPageForPath(
  role: AssistantPageRole,
  pathname: string,
): AssistantPageReference | undefined {
  return assistantPageRegistry.find((page) => {
    if (page.role !== role) return false
    if (!page.route.includes('[id]')) return page.route === pathname
    const routePattern = new RegExp(`^${page.route.replace('[id]', '[^/]+')}$`)
    return routePattern.test(pathname)
  })
}

export function isPageContextQuestion(question: string): boolean {
  return /\b(?:this|current|here|page|screen|button|form|next step|what should i do|how do i|where do i|why can(?:not|'t) i)\b|इस पेज|इस स्क्रीन|यहाँ|यहां|बटन|फ़ॉर्म|फॉर्म|अगला कदम|क्या करूँ|कैसे करूँ|कहाँ जाऊँ|कहां जाऊं/iu.test(question)
}

export function getPageSuggestions(
  reference: AssistantPageReference | undefined,
  role: AssistantPageRole,
  language: AssistantLanguage,
): readonly string[] {
  if (!reference) return []
  const page = getAssistantPageContext(reference, role)
  const suggestions = page?.suggestions as Partial<Record<AssistantLanguage, readonly string[]>> | undefined
  return suggestions?.[language] ?? suggestions?.en ?? []
}
