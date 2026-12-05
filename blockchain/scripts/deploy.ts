import { network } from "hardhat";
import { validateTraceabilityContract } from "../src/chain.js";

const connection = await network.getOrCreate();
const { ethers } = connection;
const chain = await ethers.provider.getNetwork();
if (chain.chainId !== 31337n) {
  throw new Error(`Local deployment requires chain ID 31337; connected to ${chain.chainId}.`);
}

const contract = await ethers.deployContract("AgriBridgeTraceability");
await contract.waitForDeployment();
const address = await contract.getAddress();
const verifiedAddress = await validateTraceabilityContract(ethers.provider, 31337n, address);
console.log(`AgriBridgeTraceability deployed on local chain at ${verifiedAddress}`);
