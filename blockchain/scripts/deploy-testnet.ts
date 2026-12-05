import { network } from "hardhat";
import { validateTraceabilityContract } from "../src/chain.js";

const profile = process.env.TRACEABILITY_NETWORK_PROFILE?.trim();
const approval = process.env.AGRIBRIDGE_APPROVE_SEPOLIA_DEPLOYMENT?.trim();
const rpcUrl = process.env.TRACEABILITY_RPC_URL?.trim();
const privateKey = process.env.TRACEABILITY_SIGNER_PRIVATE_KEY?.trim();

if (profile !== "sepolia"
  || approval !== "btcfpfmiyuwqkxltimin"
  || !rpcUrl
  || !/^https:\/\//i.test(rpcUrl)
  || !privateKey
  || !/^0x[0-9a-fA-F]{64}$/.test(privateKey)) {
  throw new Error("Sepolia deployment is disabled: owner approval, HTTPS RPC, and a testnet wallet are required.");
}

const connection = await network.getOrCreate();
const { ethers } = connection;
const chain = await ethers.provider.getNetwork();
if (chain.chainId !== 11155111n) {
  throw new Error(`Sepolia deployment requires chain ID 11155111; connected to ${chain.chainId}.`);
}

const signers = await ethers.getSigners();
if (signers.length !== 1) {
  throw new Error("Sepolia deployment requires exactly one dedicated testnet signer.");
}

const contract = await ethers.deployContract("AgriBridgeTraceability");
await contract.waitForDeployment();
const address = await contract.getAddress();
const verifiedAddress = await validateTraceabilityContract(
  ethers.provider,
  11155111n,
  address,
);

console.log("AgriBridgeTraceability Sepolia deployment prepared.");
console.log(`Contract address: ${verifiedAddress}`);
