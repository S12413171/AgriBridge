import assert from "node:assert/strict";
import { describe, it } from "mocha";
import { network } from "hardhat";
import { validateTraceabilityContract } from "../src/chain.js";
import { hashEvidence } from "../src/evidence.js";

const ZERO = `0x${"0".repeat(64)}`;
const id = (value: number) => `0x${value.toString(16).padStart(64, "0")}`;

describe("AgriBridgeTraceability", () => {
  async function deploy() {
    const { ethers } = await network.getOrCreate();
    const [owner, writer, outsider] = await ethers.getSigners();
    const contract = await ethers.deployContract("AgriBridgeTraceability");
    await contract.waitForDeployment();
    return { contract, owner, writer, outsider };
  }

  it("allows an authorized writer and retrieves the immutable evidence anchor", async () => {
    const { contract, owner, writer } = await deploy();
    await contract.getFunction("setWriter")(writer.address, true);
    const evidenceHash = hashEvidence({ schema_version: 1, decision: "approved" });
    await contract.connect(writer).getFunction("anchorEvent")(id(1), 2, id(2), id(3), evidenceHash);

    const record = await contract.getFunction("getTraceEvent")(id(1));
    assert.equal(record[0], 2n);
    assert.equal(record[1], id(2));
    assert.equal(record[2], id(3));
    assert.equal(record[3], evidenceHash);
    assert.equal(record[5], writer.address);
    assert.ok(record[4] > 0n);
    assert.equal(await contract.getFunction("hasEvent")(id(1)), true);
    assert.equal(await contract.getFunction("eventCount")(), 1n);
    assert.equal(await contract.getFunction("authorizedWriters")(owner.address), true);
    await contract.getFunction("setWriter")(writer.address, false);
    await assert.rejects(
      contract.connect(writer).getFunction("anchorEvent")(id(4), 0, id(2), ZERO, id(3)),
    );
  });

  it("rejects unauthorized writers and unauthorized writer administration", async () => {
    const { contract, outsider } = await deploy();
    await assert.rejects(
      contract.connect(outsider).getFunction("anchorEvent")(id(1), 0, id(2), ZERO, id(3)),
    );
    await assert.rejects(
      contract.connect(outsider).getFunction("setWriter")(outsider.address, true),
    );
  });

  it("rejects duplicate event IDs without replacing the original evidence", async () => {
    const { contract } = await deploy();
    await contract.getFunction("anchorEvent")(id(1), 0, id(2), ZERO, id(3));
    await assert.rejects(contract.getFunction("anchorEvent")(id(1), 0, id(2), ZERO, id(4)));
    assert.equal((await contract.getFunction("getTraceEvent")(id(1)))[3], id(3));
    assert.equal(await contract.getFunction("eventCount")(), 1n);
  });

  it("anchors one order and multiple supplier allocations atomically", async () => {
    const { contract } = await deploy();
    await contract.getFunction("anchorOrderWithAllocations")(
      id(10),
      id(11),
      id(12),
      [id(20), id(21)],
      [id(30), id(31)],
      [id(40), id(41)],
    );

    assert.equal(await contract.getFunction("eventCount")(), 3n);
    const order = await contract.getFunction("getTraceEvent")(id(10));
    const firstAllocation = await contract.getFunction("getTraceEvent")(id(20));
    const secondAllocation = await contract.getFunction("getTraceEvent")(id(21));
    assert.equal(order[0], 1n);
    assert.equal(firstAllocation[0], 2n);
    assert.equal(firstAllocation[2], id(10));
    assert.equal(firstAllocation[1], id(30));
    assert.equal(firstAllocation[3], id(40));
    assert.equal(secondAllocation[1], id(31));
    assert.equal(secondAllocation[3], id(41));
  });

  it("rejects invalid anchors and rolls back a partially duplicated allocation batch", async () => {
    const { contract } = await deploy();
    await assert.rejects(contract.getFunction("anchorEvent")(ZERO, 0, id(2), ZERO, id(3)));
    await assert.rejects(contract.getFunction("anchorEvent")(id(1), 0, ZERO, ZERO, id(3)));
    await assert.rejects(contract.getFunction("anchorEvent")(id(1), 0, id(2), ZERO, ZERO));
    await assert.rejects(contract.getFunction("anchorEvent")(id(1), 8, id(2), ZERO, id(3)));
    await assert.rejects(
      contract.getFunction("anchorOrderWithAllocations")(
        id(10), id(11), id(12), [id(20)], [], [id(40)],
      ),
    );

    await contract.getFunction("anchorEvent")(id(21), 0, id(22), ZERO, id(23));
    await assert.rejects(
      contract.getFunction("anchorOrderWithAllocations")(
        id(10),
        id(11),
        id(12),
        [id(20), id(21)],
        [id(30), id(31)],
        [id(40), id(41)],
      ),
    );
    assert.equal(await contract.getFunction("hasEvent")(id(10)), false);
    assert.equal(await contract.getFunction("hasEvent")(id(20)), false);
    assert.equal(await contract.getFunction("eventCount")(), 1n);
  });

  it("rejects lookup of an event that was never anchored", async () => {
    const { contract } = await deploy();
    await assert.rejects(contract.getFunction("getTraceEvent")(id(99)));
  });

  it("validates the configured chain and deployed contract address", async () => {
    const { contract, owner } = await deploy();
    const { ethers } = await network.getOrCreate();
    const address = await contract.getAddress();

    assert.equal(
      await validateTraceabilityContract(ethers.provider, 31337n, address),
      address,
    );
    await assert.rejects(
      validateTraceabilityContract(ethers.provider, 1n, address),
      /chain ID mismatch/,
    );
    await assert.rejects(
      validateTraceabilityContract(ethers.provider, 31337n, owner.address),
      /No contract bytecode/,
    );
    await assert.rejects(
      validateTraceabilityContract(ethers.provider, 31337n, ethers.ZeroAddress),
      /zero address/,
    );
  });
});
