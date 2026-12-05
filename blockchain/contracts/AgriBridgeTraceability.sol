// SPDX-License-Identifier: MIT
pragma solidity ^0.8.28;

contract AgriBridgeTraceability {
    enum EventType {
        ProductQualityEvidence,
        OrderCreated,
        SupplierAllocation,
        ConsignmentVerified,
        VerificationRejected,
        VerificationResolution,
        DispatchConfirmed,
        DeliveryConfirmed
    }

    struct TraceEvent {
        EventType eventType;
        bytes32 subjectId;
        bytes32 relatedEventId;
        bytes32 evidenceHash;
        uint64 anchoredAt;
        address writer;
    }

    error UnauthorizedOwner();
    error UnauthorizedWriter();
    error InvalidInput();
    error DuplicateEvent(bytes32 eventId);
    error EventNotFound(bytes32 eventId);

    address public owner;
    uint256 public eventCount;

    mapping(address => bool) public authorizedWriters;
    mapping(bytes32 => bool) private _eventExists;
    mapping(bytes32 => TraceEvent) private _events;

    event WriterAuthorizationUpdated(address indexed writer, bool authorized);
    event TraceEventAnchored(
        bytes32 indexed eventId,
        EventType eventType,
        bytes32 indexed subjectId,
        bytes32 relatedEventId,
        bytes32 evidenceHash,
        uint64 anchoredAt,
        address indexed writer
    );

    modifier onlyOwner() {
        if (msg.sender != owner) revert UnauthorizedOwner();
        _;
    }

    modifier onlyWriter() {
        if (!authorizedWriters[msg.sender]) revert UnauthorizedWriter();
        _;
    }

    constructor() {
        owner = msg.sender;
        authorizedWriters[msg.sender] = true;
        emit WriterAuthorizationUpdated(msg.sender, true);
    }

    function setWriter(address writer, bool authorized) external onlyOwner {
        if (writer == address(0)) revert InvalidInput();
        authorizedWriters[writer] = authorized;
        emit WriterAuthorizationUpdated(writer, authorized);
    }

    function anchorEvent(
        bytes32 eventId,
        EventType eventType,
        bytes32 subjectId,
        bytes32 relatedEventId,
        bytes32 evidenceHash
    ) external onlyWriter {
        _anchor(eventId, eventType, subjectId, relatedEventId, evidenceHash);
    }

    function anchorOrderWithAllocations(
        bytes32 orderEventId,
        bytes32 orderId,
        bytes32 orderEvidenceHash,
        bytes32[] calldata allocationEventIds,
        bytes32[] calldata supplierIds,
        bytes32[] calldata allocationEvidenceHashes
    ) external onlyWriter {
        uint256 allocationCount = allocationEventIds.length;
        if (
            allocationCount == 0 ||
            allocationCount > 100 ||
            supplierIds.length != allocationCount ||
            allocationEvidenceHashes.length != allocationCount
        ) revert InvalidInput();

        _anchor(orderEventId, EventType.OrderCreated, orderId, bytes32(0), orderEvidenceHash);
        for (uint256 i = 0; i < allocationCount; i++) {
            _anchor(
                allocationEventIds[i],
                EventType.SupplierAllocation,
                supplierIds[i],
                orderEventId,
                allocationEvidenceHashes[i]
            );
        }
    }

    function hasEvent(bytes32 eventId) external view returns (bool) {
        return _eventExists[eventId];
    }

    function getTraceEvent(bytes32 eventId) external view returns (TraceEvent memory) {
        if (!_eventExists[eventId]) revert EventNotFound(eventId);
        return _events[eventId];
    }

    function _anchor(
        bytes32 eventId,
        EventType eventType,
        bytes32 subjectId,
        bytes32 relatedEventId,
        bytes32 evidenceHash
    ) private {
        if (
            eventId == bytes32(0) ||
            subjectId == bytes32(0) ||
            evidenceHash == bytes32(0)
        ) revert InvalidInput();
        if (_eventExists[eventId]) revert DuplicateEvent(eventId);

        uint64 anchoredAt = uint64(block.timestamp);
        _eventExists[eventId] = true;
        _events[eventId] = TraceEvent({
            eventType: eventType,
            subjectId: subjectId,
            relatedEventId: relatedEventId,
            evidenceHash: evidenceHash,
            anchoredAt: anchoredAt,
            writer: msg.sender
        });
        eventCount += 1;

        emit TraceEventAnchored(
            eventId,
            eventType,
            subjectId,
            relatedEventId,
            evidenceHash,
            anchoredAt,
            msg.sender
        );
    }
}
